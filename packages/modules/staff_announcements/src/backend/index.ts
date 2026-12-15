import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminNotificationRecordPort,
  AdminRolePort,
  AdminUserReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  lazyPort,
  type ModuleContext,
  type RequireAdminAnyFactory,
  type RequireAdminFactory,
  type SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { StaffAnnouncementAudienceEntry } from './entities/staff-announcement-audience-entry.entity.js';
import { StaffAnnouncementRecipient } from './entities/staff-announcement-recipient.entity.js';
import { StaffAnnouncement } from './entities/staff-announcement.entity.js';
import type { StaffAnnouncementsPorts } from './ports.js';
import type { StaffAnnouncementsRouteDeps } from './routes/deps.js';
import { registerStaffAnnouncementsInboxRoutes } from './routes/routes.inbox.js';
import { registerStaffAnnouncementsManageRoutes } from './routes/routes.manage.js';
import { registerStaffAnnouncementsReportRoutes } from './routes/routes.report.js';
import { AnnouncementService } from './services/announcement-service.js';
import { InboxService } from './services/inbox-service.js';
import { ReportService } from './services/report-service.js';

/** The erasure this module's manifest declares in `erasureActions` (FR-010). */
const ERASE_FOR_ADMIN_USER_ACTION = 'staff_announcement.recipient.erase_for_admin_user';

export interface StaffAnnouncementsCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireAdminAny: RequireAdminAnyFactory;
  readonly staffAnnouncementsPorts: StaffAnnouncementsPorts;
  readonly staffAnnouncementService: AnnouncementService;
  readonly staffAnnouncementInboxService: InboxService;
  readonly staffAnnouncementReportService: ReportService;
}

/**
 * `staff_announcements` — composed by the kernel container
 * (`specs/212-staff-announcements/contracts/module-manifest.md` §2). Every area
 * registers through this one function (`check:port-dependencies` reads only
 * this file). No published port, worker, subscriber, timer or boot hook.
 */
export function registerModule(ctx: ModuleContext): void {
  // --- Ports -------------------------------------------------------------
  // Each foreign port as a `lazyPort`: resolved on every use, so a call
  // answers on its owner's effective state then, never on a captured one.
  ctx.di.register({
    staffAnnouncementsPorts: ctx
      .asFunction(
        (): StaffAnnouncementsPorts => ({
          bell: lazyPort<AdminNotificationRecordPort<EntityManager>>(ctx, 'adminNotificationRecordPort'),
          adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          adminRoles: lazyPort<AdminRolePort>(ctx, 'adminRolePort'),
          settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
        }),
      )
      .singleton(),
  });

  // --- Services ----------------------------------------------------------
  // Every write runs as a Command on the bus (Principle XIII).
  ctx.di.register({
    staffAnnouncementService: ctx
      .asFunction(
        ({ emFactory, commandBus, staffAnnouncementsPorts }: StaffAnnouncementsCradle) =>
          new AnnouncementService({ emFactory, commandBus, ports: staffAnnouncementsPorts }),
      )
      .singleton(),
    staffAnnouncementInboxService: ctx
      .asFunction(
        ({ emFactory, commandBus, staffAnnouncementsPorts }: StaffAnnouncementsCradle) =>
          new InboxService({ emFactory, commandBus, ports: staffAnnouncementsPorts }),
      )
      .singleton(),
    staffAnnouncementReportService: ctx
      .asFunction(
        ({ emFactory, staffAnnouncementsPorts }: StaffAnnouncementsCradle) =>
          new ReportService({ emFactory, ports: staffAnnouncementsPorts }),
      )
      .singleton(),
  });

  // --- Erasure -----------------------------------------------------------
  // The kernel's grant for the declared erasure, closed over by the erasure
  // service (Phase 11) and never registered in the container: the bus runs
  // the erasure Command only with it.
  const erasure = ctx.erasureGrant(ERASE_FOR_ADMIN_USER_ACTION);
  void erasure;

  // --- Routes ------------------------------------------------------------
  // Registered through `ctx.routes`, gated on the module's effective state:
  // 503 `MODULE_DISABLED` while it is off.
  ctx.routes(async (app) => {
    const { requireAdmin, requireAdminAny, staffAnnouncementsPorts } =
      ctx.cradle<StaffAnnouncementsCradle>();
    const deps: StaffAnnouncementsRouteDeps = {
      requireAdmin,
      requireAdminAny,
      ports: staffAnnouncementsPorts,
      announcements: () => ctx.cradle<StaffAnnouncementsCradle>().staffAnnouncementService,
      inbox: () => ctx.cradle<StaffAnnouncementsCradle>().staffAnnouncementInboxService,
      reports: () => ctx.cradle<StaffAnnouncementsCradle>().staffAnnouncementReportService,
    };
    await registerStaffAnnouncementsManageRoutes(app, deps);
    await registerStaffAnnouncementsReportRoutes(app, deps);
    await registerStaffAnnouncementsInboxRoutes(app, deps);
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and no named class export (D-168).
 */
export const entities = [StaffAnnouncement, StaffAnnouncementAudienceEntry, StaffAnnouncementRecipient];
