import type { FastifyRequest } from 'fastify';
import {
  ADMIN_FEEDBACK_SETTING_CODES,
  type AdminUserReadPort,
  type SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import { outboundDestinationSettingValidator, outboundFetchLike } from '@endora-commerce/platform/http';
import {
  configuredPublicApiBaseUrl,
  lazyPort,
  type ModuleContext,
  type RequireAdminFactory,
  type SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { AdminFeedbackSender } from './feedback-sender.js';
import { readPlatformRelease } from './platform-release.js';
import { registerAdminFeedbackRoutes } from './routes.js';

/**
 * `admin_feedback` — an administrator's feedback, relayed to the makers of
 * Endora Commerce (issue #379). No table, no worker, no subscriber: one
 * service and one route.
 */
export interface AdminFeedbackCradle {
  readonly requireAdmin: RequireAdminFactory;
  readonly adminContextResolver: (request: FastifyRequest) => { adminUserId: string };
  readonly adminFeedbackSender: AdminFeedbackSender;
}

export function registerModule(ctx: ModuleContext): void {
  // The relay address is where feedback is sent: a save is refused unless
  // it points at a public (or allow-listed) address.
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      outboundDestinationSettingValidator({
        contributorModuleId: 'admin_feedback',
        codes: [ADMIN_FEEDBACK_SETTING_CODES.RELAY_URL],
      }),
    );
  });
  ctx.di.register({
    adminFeedbackSender: ctx
      .asFunction(
        () =>
          new AdminFeedbackSender({
            // Ports of other modules — lazy, resolved per call, never captured.
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            // The relay is an operator-configured destination: sent only to a
            // public (or allow-listed) address, checked as the request connects.
            fetch: outboundFetchLike(),
            platformVersion: readPlatformRelease(),
            apiUrl: () => configuredPublicApiBaseUrl(),
            logger: ctx.log,
          }),
      )
      .singleton(),
  });

  ctx.routes(async (app) => {
    const { adminFeedbackSender, requireAdmin, adminContextResolver } =
      ctx.cradle<AdminFeedbackCradle>();
    await registerAdminFeedbackRoutes(app, {
      sender: adminFeedbackSender,
      requireAdmin,
      resolveAdminContext: adminContextResolver,
    });
  });
}

/**
 * The module's persisted entity classes (D-168). Feedback is stored nowhere,
 * so the array is empty and stays empty.
 */
export const entities: readonly never[] = [];
