import type { RequireAdminAnyFactory, RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { StaffAnnouncementsPorts } from '../ports.js';
import type { AnnouncementService } from '../services/announcement-service.js';
import type { InboxService } from '../services/inbox-service.js';
import type { ReportService } from '../services/report-service.js';

/** What every route file of the module is handed by the composition root. */
export interface StaffAnnouncementsRouteDeps {
  requireAdmin: RequireAdminFactory;
  requireAdminAny: RequireAdminAnyFactory;
  ports: StaffAnnouncementsPorts;
  /** The management service, resolved from the container per request. */
  announcements: () => AnnouncementService;
  /** The recipient-side service. */
  inbox: () => InboxService;
  /** The read report service. */
  reports: () => ReportService;
}
