import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AdminZoneContributionSchema,
  AdminZoneNameSchema,
  RECORD_TAB_HOSTS,
  RECORD_TAB_ZONE_NAMES,
  isRecordTabZoneName,
  type AdminZoneProps,
  type OrderDetailZoneProps,
  type RecordTabZoneName,
} from './admin-contributions.js';

/**
 * `order.detail.tabs` — the order detail's record-tab zone
 * (`specs/197-universal-record-tabs/` WP-4, T031; RT8, RT10, RT11, data-model §1 and §3). Its props
 * are the reused `OrderDetailZoneProps`, the order's id and nothing else (layer 1: the screen has no
 * Save); its declaration reserves the screen's four own tabs, with Overview as the default.
 */
describe('the order.detail.tabs record-tab zone', () => {
  it('is a declared member of the closed zone enum and a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('order.detail.tabs');
    expect(RECORD_TAB_ZONE_NAMES).toContain('order.detail.tabs');
    expect(isRecordTabZoneName('order.detail.tabs')).toBe(true);
    expectTypeOf<'order.detail.tabs'>().toExtend<RecordTabZoneName>();
  });

  it('carries the order id and nothing else', () => {
    expectTypeOf<AdminZoneProps<'order.detail.tabs'>>().toEqualTypeOf<OrderDetailZoneProps>();
    expectTypeOf<keyof AdminZoneProps<'order.detail.tabs'>>().toEqualTypeOf<'orderId'>();
  });

  it('requires tab data and accepts a namespaced tab id', () => {
    expect(AdminZoneContributionSchema.safeParse({ zone: 'order.detail.tabs', weight: 0 }).success).toBe(false);
    const tab = { id: 'complaints.claims', labelKey: 'recordTab.label' };
    expect(AdminZoneContributionSchema.parse({ zone: 'order.detail.tabs', weight: 100, tab }).tab).toEqual(tab);
  });

  it('declares orders’ own four tabs, with Overview as the default', () => {
    expect(RECORD_TAB_HOSTS['order.detail.tabs']).toEqual({
      hostModule: 'orders',
      reservedIds: ['overview', 'payment', 'delivery', 'comments'],
      defaultTab: 'overview',
    });
  });

  it('leaves the Payment tab-body zone a plain zone (OQ-5 = A)', () => {
    expect(isRecordTabZoneName('order.detail.payment')).toBe(false);
    expect(AdminZoneContributionSchema.safeParse({ zone: 'order.detail.payment', weight: 0 }).success).toBe(true);
  });
});
