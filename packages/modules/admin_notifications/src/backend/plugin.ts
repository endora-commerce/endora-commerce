import type { FastifyInstance } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AdminNotificationService } from './services/admin-notification-service.js';
import { registerAdminNotificationsRoutes } from './routes.admin.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Composition root for the admin_notifications module.
 *
 * The service is exposed on the handle so other modules (organizations,
 * inventory, quote_requests, …) can write entries by injection without
 * reaching across module boundaries. The admin routes are mounted lazily
 * via `plugin(app)` and are gated by the existing admin-permission factory.
 */
export interface AdminNotificationsModuleOptions {
  emFactory: () => EntityManager;
  requireAdmin: RequireAdminFactory;
  /** `admin_roles`' `listPermissions`; decides which `all_admins` entries are read (issues #518, #2909). */
  listPermissions: (adminUserId: string) => Promise<readonly string[]>;
  /**
   * The ids of the modules effectively present now, asked per request; an
   * entry whose `sourceModuleId` is not among them is hidden. Required.
   */
  presentModuleIds: () => readonly string[];
  /** Cap of unread per audience before older entries auto-archive. Default 50. */
  maxUnreadPerAudience?: number;
}

export interface AdminNotificationsModuleHandle {
  adminNotificationService: AdminNotificationService;
}

export function adminNotificationsModule(options: AdminNotificationsModuleOptions): {
  plugin: (app: FastifyInstance) => Promise<void>;
  handle: AdminNotificationsModuleHandle;
} {
  const adminNotificationService = new AdminNotificationService(options.emFactory, {
    maxUnreadPerAudience: options.maxUnreadPerAudience ?? 50,
    presentModuleIds: options.presentModuleIds,
  });

  return {
    handle: { adminNotificationService },
    plugin: async (app: FastifyInstance): Promise<void> => {
      await registerAdminNotificationsRoutes(app, {
        adminNotificationService,
        requireAdmin: options.requireAdmin,
        listPermissions: options.listPermissions,
        presentModuleIds: options.presentModuleIds,
      });
    },
  };
}
