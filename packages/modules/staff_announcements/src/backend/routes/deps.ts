import type { RequireAdminAnyFactory, RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { StaffAnnouncementsPorts } from '../ports.js';

/** What every route file of the module is handed by the composition root. */
export interface StaffAnnouncementsRouteDeps {
  requireAdmin: RequireAdminFactory;
  requireAdminAny: RequireAdminAnyFactory;
  ports: StaffAnnouncementsPorts;
}
