import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  GroupCreateRequestSchema,
  GroupUpdateRequestSchema,
  ResetValueQuerySchema,
  SetValueRequestSchema,
  SettingsListQuerySchema,
  type SettingDto,
  type SettingGroupDto,
  type SettingGroupRowsResponse,
  type SettingGroupSummaryDto,
  type SettingNotice,
  type SettingNoticeInput,
  type SettingsListResponse,
  type SettingWriteConfirmation,
} from '@endora-commerce/contracts';
import type { SettingsAdminService, AdminAuditContext } from './services/settings-admin.service.js';
import type { SettingPermissionLookup } from './services/setting-permissions.js';
import type { Setting } from '@endora-commerce/platform/kernel';
import { groupNames } from './commands/settings.commands.js';
import type { SettingGroup } from '@endora-commerce/platform/kernel';
import type { SettingValue } from '@endora-commerce/platform/kernel';
import { secretValueIsSet } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * Admin HTTP surface — feature 004 / US2 (T035).
 *
 * Mounts under `/api/v1/admin/settings/*` with:
 *   - GET    /                    — list groups + settings (settings.read)
 *   - GET    /:code               — single setting detail (settings.read)
 *   - PUT    /:code/value         — set value (settings.write)
 *   - DELETE /:code/values        — reset values (settings.write)
 *   - GET    /groups              — list groups only (settings.read)
 *   - POST   /groups              — create manual group (settings.write)
 *   - PATCH  /groups/:code        — rename / rescope (settings.write)
 *   - DELETE /groups/:code        — delete + reassign (settings.write)
 *
 * `If-Match` is parsed via the request body's `expectedVersion` field for
 * mutations that warrant optimistic concurrency (matching feature 003's
 * pattern; see services/settings-admin.service.ts). Stale → 409
 * VERSION_CONFLICT.
 *
 * The four value routes respect the module that owns a setting:
 *   - a `hidden` setting is managed only through its owner's own surface, so
 *     `GET /:code`, `PUT /:code/value` and `DELETE /:code/values` answer 404
 *     `SETTING_NOT_REGISTERED` for it, as the list leaves it out;
 *   - a setting whose manifest declares `readPermission` / `writePermission`
 *     needs that code on top of `settings:read` / `settings:write`. `GET /:code`
 *     and the writes answer 403 without it; the list leaves out a setting the
 *     caller may not read and returns one it may not change with
 *     `editable: false` and `missingWritePermission`.
 */

export interface SettingsAdminDeps {
  adminService: SettingsAdminService;
  requireAdmin: RequireAdminFactory;
  resolveAdminAuditContext?: (req: FastifyRequest) => AdminAuditContext;
  /**
   * Issue #930 — the owning module's notice for a setting whose stored value
   * is not in force. Absent in a composition without the registry: no notice.
   */
  noticeFor?: (input: SettingNoticeInput) => Promise<SettingNotice | null>;
  /**
   * Issue #349, E-349-1 — the owning module's question before a write. Absent
   * in a composition without the registry: nothing is asked.
   */
  confirmationFor?: (input: SettingNoticeInput) => Promise<SettingWriteConfirmation | null>;
  /**
   * The `readPermission` / `writePermission` each setting's manifest declares.
   * Required: absent, a declared permission would silently not be asked for.
   */
  permissionDeclarations: SettingPermissionLookup;
}

interface SetValueWithVersion {
  expectedVersion?: string;
}

export async function registerSettingsAdminRoutes(
  app: FastifyInstance,
  deps: SettingsAdminDeps,
): Promise<void> {
  const { adminService, requireAdmin, resolveAdminAuditContext, noticeFor, confirmationFor } = deps;
  const { permissionDeclarations } = deps;

  const auditContext = (request: FastifyRequest): AdminAuditContext => {
    const ctx = resolveAdminAuditContext?.(request) ?? {
      actorAdminUserId: null,
    };
    const rid = request.headers['x-request-id'];
    // Issue #349, E-349-1 — the session the write was made from, so a
    // `settings.value_changed` subscriber that ends sessions can spare it.
    const actor = request.actor;
    return {
      ...ctx,
      requestId: typeof rid === 'string' ? rid : null,
      ...(actor?.kind === 'admin' && actor.sessionId !== undefined ? { actorSessionId: actor.sessionId } : {}),
    };
  };

  function setEtag(reply: FastifyReply, version: string): void {
    reply.header('etag', `"${version}"`);
  }

  /**
   * Whether the caller holds `permission`, asked through the same guard the
   * route's `preHandler` uses, so the answer — and a refusal's envelope — cannot
   * differ from a route gated on the code. Only the guard's 403 means "no"; a
   * 401 or anything else is not a permission answer and goes through.
   */
  async function holds(
    request: FastifyRequest,
    reply: FastifyReply,
    permission: string,
  ): Promise<boolean> {
    try {
      await requireAdmin(permission)(request, reply);
      return true;
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 403) return false;
      throw err;
    }
  }

  /** The declared write permission the caller lacks, or `undefined`. */
  async function missingWritePermissionOf(
    request: FastifyRequest,
    reply: FastifyReply,
    code: string,
    held: (permission: string) => Promise<boolean> = (permission) => holds(request, reply, permission),
  ): Promise<string | undefined> {
    const { writePermission } = permissionDeclarations.forCode(code);
    if (writePermission === undefined) return undefined;
    return (await held(writePermission)) ? undefined : writePermission;
  }

  /**
   * The second gate of the four value routes, after `settings:read` /
   * `settings:write`: a hidden setting is not served here at all, and a
   * declared owner permission is required on top of the `settings:*` one.
   *
   * A code no setting has falls through, so the handler answers it exactly as
   * before. A hidden one answers the same 404 code, so these routes say nothing
   * about a setting that is managed elsewhere.
   */
  function ownerGate(access: 'read' | 'write') {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const { code } = request.params as { code: string };
      const visibility = await adminService.findSettingVisibility(code);
      if (visibility?.hidden) {
        throw new HttpError(
          404,
          ERROR_CODES.SETTING_NOT_REGISTERED,
          `Setting "${code}" is managed by its owning module and is not served by the generic settings routes.`,
        );
      }
      const declared = permissionDeclarations.forCode(code);
      const permission = access === 'read' ? declared.readPermission : declared.writePermission;
      if (permission !== undefined) await requireAdmin(permission)(request, reply);
    };
  }

  /**
   * Feature 073 — the presence classification the service computed. Passed
   * through rather than recomputed: `present` is decided in exactly one place
   * so two implementations cannot disagree. Defaults to editable for the two
   * call sites that have no classification (group CRUD echoes).
   */
  interface SettingClassification {
    editable: boolean;
    activationControl: boolean;
    /** The declared write permission the caller lacks; forces `editable: false`. */
    missingWritePermission?: string | undefined;
    /** Issue #930 — computed by {@link commentaryOf}; absent means no `notice` key at all. */
    notice?: SettingNotice | undefined;
    /** Issue #349, E-349-1 — computed by {@link commentaryOf}; absent means no `confirmation` key. */
    confirmation?: SettingWriteConfirmation | undefined;
  }

  /**
   * Issue #930 — asks the owning module whether the platform-wide value in
   * force is what the stored value says; and (issue #349, E-349-1) what to ask
   * before a write. A `secret` value is never handed out.
   */
  async function commentaryOf(
    setting: Setting,
    language: string,
  ): Promise<{ notice?: SettingNotice; confirmation?: SettingWriteConfirmation }> {
    const input: SettingNoticeInput = {
      code: setting.code,
      ownerModuleId: setting.ownerModule,
      value: setting.valueType === 'secret' ? null : setting.globalValue ?? setting.defaultValue,
      language,
    };
    const [notice, confirmation] = await Promise.all([
      noticeFor ? noticeFor(input) : null,
      confirmationFor ? confirmationFor(input) : null,
    ]);
    return {
      ...(notice ? { notice } : {}),
      ...(confirmation ? { confirmation } : {}),
    };
  }

  function serializeSetting(
    setting: Setting,
    values: SettingValue[],
    classification: SettingClassification = { editable: true, activationControl: false },
  ): SettingDto {
    // Secret settings are write-only (feature 043, FR-021): every read
    // replaces stored values with null + isSet indicators. The plaintext (or
    // its ciphertext envelope) never leaves the backend through this API.
    const isSecret = setting.valueType === 'secret';
    return {
      id: setting.id,
      code: setting.code,
      name: setting.name,
      description: setting.description ?? null,
      valueType: setting.valueType,
      ownerModule: setting.ownerModule,
      salesChannelCodes: setting.salesChannels.getItems().map((c) => c.code),
      enumOptions: setting.enumOptions ?? null,
      configurationType: setting.configurationType ?? null,
      referenceSource: setting.referenceSource ?? null,
      referenceFilter: setting.referenceFilter ?? null,
      multiline: setting.multiline,
      defaultValue: isSecret ? null : setting.defaultValue,
      globalValue: isSecret ? null : setting.globalValue ?? null,
      ...(isSecret ? { globalValueIsSet: secretValueIsSet(setting.globalValue) } : {}),
      valuesByChannel: values.map((v) => ({
        salesChannelId: v.salesChannel.id,
        salesChannelCode: v.salesChannel.code,
        value: isSecret ? null : v.value,
        ...(isSecret ? { isSet: secretValueIsSet(v.value) } : {}),
        updatedAt: v.updatedAt.toISOString(),
      })),
      version: adminService.computeSettingVersion(setting, values),
      editable: classification.editable && classification.missingWritePermission === undefined,
      activationControl: classification.activationControl,
      ...(classification.missingWritePermission !== undefined
        ? { missingWritePermission: classification.missingWritePermission }
        : {}),
      ...(classification.notice ? { notice: classification.notice } : {}),
      ...(classification.confirmation ? { confirmation: classification.confirmation } : {}),
    };
  }

  async function serializeGroup(
    group: SettingGroup,
    settings: Array<{
      setting: Setting;
      values: SettingValue[];
      editable: boolean;
      activationControl: boolean;
      missingWritePermission?: string | undefined;
    }>,
    language: string,
  ): Promise<SettingGroupDto> {
    const commentary = await Promise.all(settings.map((s) => commentaryOf(s.setting, language)));
    return {
      id: group.id,
      code: group.code,
      ...groupNames(group),
      isSystemProtected: group.isSystemProtected,
      ownerModule: group.ownerModule,
      salesChannelCodes: group.salesChannels.getItems().map((c) => c.code),
      settings: settings.map((s, i) =>
        serializeSetting(s.setting, s.values, {
          editable: s.editable,
          activationControl: s.activationControl,
          missingWritePermission: s.missingWritePermission,
          ...commentary[i],
        }),
      ),
    };
  }

  // --------------------------------------------------------------------
  // List + detail
  // --------------------------------------------------------------------

  app.get(
    '/api/v1/admin/settings',
    { preHandler: requireAdmin('settings:read') },
    async (request, reply): Promise<SettingsListResponse> => {
      const q = SettingsListQuerySchema.parse(request.query ?? {});
      const filter = q.groupCode ? { groupCode: q.groupCode } : undefined;
      const result = await adminService.listGroups(filter);
      // One answer per code per request: a list names few distinct codes.
      const answers = new Map<string, boolean>();
      const held = async (permission: string): Promise<boolean> => {
        const known = answers.get(permission);
        if (known !== undefined) return known;
        const answer = await holds(request, reply, permission);
        answers.set(permission, answer);
        return answer;
      };
      const groups: Array<{ group: SettingGroup; settings: Parameters<typeof serializeGroup>[1] }> = [];
      for (const { group, settings } of result.groups) {
        const readable: Parameters<typeof serializeGroup>[1] = [];
        for (const entry of settings) {
          const { readPermission } = permissionDeclarations.forCode(entry.setting.code);
          if (readPermission !== undefined && !(await held(readPermission))) continue;
          readable.push({
            ...entry,
            missingWritePermission: await missingWritePermissionOf(request, reply, entry.setting.code, held),
          });
        }
        // As for hidden settings: a group whose every setting the caller may not
        // read is dropped, while a genuinely empty group is kept.
        if (readable.length === 0 && settings.length > 0) continue;
        groups.push({ group, settings: readable });
      }
      const language = await request.responseLanguage();
      return {
        groups: await Promise.all(groups.map((g) => serializeGroup(g.group, g.settings, language))),
      };
    },
  );

  app.get<{ Params: { code: string } }>(
    '/api/v1/admin/settings/:code',
    { preHandler: [requireAdmin('settings:read'), ownerGate('read')] },
    async (request, reply): Promise<SettingDto> => {
      const { setting, values, version, editable, activationControl } =
        await adminService.getSettingByCode(request.params.code);
      setEtag(reply, version);
      return serializeSetting(setting, values, {
        editable,
        activationControl,
        missingWritePermission: await missingWritePermissionOf(request, reply, setting.code),
        ...(await commentaryOf(setting, await request.responseLanguage())),
      });
    },
  );

  // --------------------------------------------------------------------
  // Value writes
  // --------------------------------------------------------------------

  app.put<{ Params: { code: string } }>(
    '/api/v1/admin/settings/:code/value',
    { preHandler: [requireAdmin('settings:write'), ownerGate('write')] },
    async (request, reply): Promise<SettingDto> => {
      const body = SetValueRequestSchema.parse(request.body);
      const expectedVersion =
        ((request.body ?? {}) as SetValueWithVersion).expectedVersion ??
        parseIfMatch(request);
      const ctx = auditContext(request);
      // Issue #2602 — a write check's refusal names channels in the reader's language.
      const language = await request.responseLanguage();
      let result;
      if (body.scope === 'all') {
        result = await adminService.setValueForAllChannels(
          request.params.code,
          body.value,
          expectedVersion,
          ctx,
          language,
        );
      } else {
        result = await adminService.setValueForSubset(
          request.params.code,
          body.salesChannelCodes,
          body.value,
          expectedVersion,
          ctx,
          language,
        );
      }
      setEtag(reply, result.newVersion);
      // Refresh full detail for the response.
      const detail = await adminService.getSettingByCode(request.params.code);
      return serializeSetting(detail.setting, detail.values, {
        editable: detail.editable,
        activationControl: detail.activationControl,
        ...(await commentaryOf(detail.setting, await request.responseLanguage())),
      });
    },
  );

  app.delete<{ Params: { code: string } }>(
    '/api/v1/admin/settings/:code/values',
    { preHandler: [requireAdmin('settings:write'), ownerGate('write')] },
    async (request, reply): Promise<SettingDto> => {
      const q = ResetValueQuerySchema.parse(request.query ?? {});
      const channelCodes = q.salesChannelCodes
        ? q.salesChannelCodes.split(',').map((c) => c.trim()).filter(Boolean)
        : undefined;
      const ctx = auditContext(request);
      const result = await adminService.resetValues(
        request.params.code,
        channelCodes,
        ctx,
      );
      setEtag(reply, result.newVersion);
      const detail = await adminService.getSettingByCode(request.params.code);
      return serializeSetting(detail.setting, detail.values, {
        editable: detail.editable,
        activationControl: detail.activationControl,
        ...(await commentaryOf(detail.setting, await request.responseLanguage())),
      });
    },
  );

  // --------------------------------------------------------------------
  // Group CRUD
  // --------------------------------------------------------------------

  app.get(
    '/api/v1/admin/settings/groups',
    { preHandler: requireAdmin('settings:read') },
    async (): Promise<SettingGroupRowsResponse> => {
      const result = await adminService.listGroups();
      return {
        groups: result.groups.map((g) => ({
          id: g.group.id,
          code: g.group.code,
          ...groupNames(g.group),
          isSystemProtected: g.group.isSystemProtected,
          ownerModule: g.group.ownerModule,
          salesChannelCodes: g.group.salesChannels.getItems().map((c) => c.code),
          settingCount: g.settings.length,
          updatedAt: g.group.updatedAt.toISOString(),
        })),
      };
    },
  );

  app.post(
    '/api/v1/admin/settings/groups',
    { preHandler: requireAdmin('settings:write') },
    async (request, reply): Promise<SettingGroupSummaryDto> => {
      const body = GroupCreateRequestSchema.parse(request.body);
      const ctx = auditContext(request);
      const created = await adminService.createGroup(
        {
          code: body.code,
          name: body.name,
          ...(body.salesChannelCodes !== undefined
            ? { salesChannelCodes: body.salesChannelCodes }
            : {}),
        },
        ctx,
      );
      reply.code(201);
      setEtag(reply, created.updatedAt.toISOString());
      return {
        id: created.id,
        code: created.code,
        ...groupNames(created),
        isSystemProtected: created.isSystemProtected,
        ownerModule: created.ownerModule,
        salesChannelCodes: created.salesChannels.getItems().map((c) => c.code),
      };
    },
  );

  app.patch<{ Params: { code: string } }>(
    '/api/v1/admin/settings/groups/:code',
    { preHandler: requireAdmin('settings:write') },
    async (request, reply): Promise<SettingGroupSummaryDto> => {
      const body = GroupUpdateRequestSchema.parse(request.body);
      const expectedVersion =
        ((request.body ?? {}) as { expectedVersion?: string }).expectedVersion ??
        parseIfMatch(request);
      const ctx = auditContext(request);
      const patch: { name?: string; salesChannelCodes?: string[] } = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.salesChannelCodes !== undefined) {
        patch.salesChannelCodes = body.salesChannelCodes;
      }
      const updated = await adminService.updateGroup(
        request.params.code,
        patch,
        expectedVersion,
        ctx,
      );
      setEtag(reply, updated.updatedAt.toISOString());
      return {
        id: updated.id,
        code: updated.code,
        ...groupNames(updated),
        isSystemProtected: updated.isSystemProtected,
        ownerModule: updated.ownerModule,
        salesChannelCodes: updated.salesChannels.getItems().map((c) => c.code),
      };
    },
  );

  app.delete<{ Params: { code: string } }>(
    '/api/v1/admin/settings/groups/:code',
    { preHandler: requireAdmin('settings:write') },
    async (request, reply) => {
      const ctx = auditContext(request);
      await adminService.deleteGroup(request.params.code, ctx);
      reply.code(204);
    },
  );
}

function parseIfMatch(request: FastifyRequest): string | null {
  const header = request.headers['if-match'];
  if (!header || typeof header !== 'string') return null;
  return header.replace(/^"|"$/g, '');
}

// Export a typed error helper so other modules can import the shape if needed.
export const _settingsRoutesErrors = ERROR_CODES;
