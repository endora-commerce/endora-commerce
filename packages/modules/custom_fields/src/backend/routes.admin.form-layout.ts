import type { FastifyInstance } from 'fastify';
import {
  ERROR_CODES,
  FormLayoutDetailSchema,
  FormLayoutListResponseSchema,
  FormLayoutResetRequestSchema,
  FormLayoutSetRequestSchema,
  FormLayoutUndoResponseSchema,
  FormLayoutWriteResponseSchema,
  type FormLayoutDetail,
  type FormLayoutListResponse,
  type FormLayoutOverrideRow,
  type FormLayoutUndoResponse,
  type FormLayoutWriteResponse,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { FormLayoutWriteResult } from './commands/form-layout-commands.js';
import type { FormLayoutService } from './services/form-layout.service.js';

export interface FormLayoutAdminDeps {
  readonly formLayoutService: FormLayoutService;
  readonly requireAdmin: RequireAdminFactory;
}

function wireRow(row: FormLayoutOverrideRow): FormLayoutWriteResponse['rows'][number] {
  return { ...row, updatedAt: new Date(row.updatedAt).toISOString() };
}

const written = (result: FormLayoutWriteResult): FormLayoutWriteResponse => ({
  formId: result.formId,
  operationId: result.operationId,
  rows: result.rows.map(wireRow),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * The operator form layout's admin API (`specs/193-admin-form-extensions/`
 * FR-095, `contracts/operator-form-layout.md` §2). Reads are gated by
 * `custom_fields:read`, writes by `custom_fields:forms`; each write is one
 * Command. A `set` or `reset` answers its `operationId`, and the undo takes
 * only that id: the revert state never travels through a client (D-300.43). Presentation only: nothing here changes what any API accepts
 * (FR-100).
 */
export function registerFormLayoutAdminRoutes(app: FastifyInstance, deps: FormLayoutAdminDeps): void {
  const { formLayoutService, requireAdmin } = deps;

  app.get(
    '/api/v1/admin/custom-fields/forms',
    { preHandler: requireAdmin('custom_fields:read'), schema: { response: { 200: FormLayoutListResponseSchema } } },
    async (): Promise<FormLayoutListResponse> => formLayoutService.list(),
  );

  app.get<{ Params: { formId: string } }>(
    '/api/v1/admin/custom-fields/forms/:formId',
    { preHandler: requireAdmin('custom_fields:read'), schema: { response: { 200: FormLayoutDetailSchema } } },
    async (request): Promise<FormLayoutDetail> => {
      const detail = await formLayoutService.detail(request.params.formId);
      if (detail === undefined) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No such form.');
      return detail;
    },
  );

  app.put<{ Params: { formId: string } }>(
    '/api/v1/admin/custom-fields/forms/:formId',
    {
      preHandler: requireAdmin('custom_fields:forms'),
      schema: { body: FormLayoutSetRequestSchema, response: { 200: FormLayoutWriteResponseSchema } },
    },
    async (request): Promise<FormLayoutWriteResponse> => {
      const body = FormLayoutSetRequestSchema.parse(request.body);
      return written(await formLayoutService.set(request.params.formId, body.fields));
    },
  );

  app.post<{ Params: { formId: string } }>(
    '/api/v1/admin/custom-fields/forms/:formId/reset',
    { preHandler: requireAdmin('custom_fields:forms'), schema: { response: { 200: FormLayoutWriteResponseSchema } } },
    async (request): Promise<FormLayoutWriteResponse> => {
      // An empty body means every row of the form.
      const body = FormLayoutResetRequestSchema.parse(request.body ?? {});
      return written(await formLayoutService.reset(request.params.formId, body.keys));
    },
  );

  app.post<{ Params: { operationId: string } }>(
    '/api/v1/admin/custom-fields/forms/operations/:operationId/undo',
    { preHandler: requireAdmin('custom_fields:forms'), schema: { response: { 200: FormLayoutUndoResponseSchema } } },
    async (request): Promise<FormLayoutUndoResponse> => {
      if (!UUID.test(request.params.operationId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No such form layout operation.');
      const { operationId, undoStatus, reverted, conflicts } = await formLayoutService.undo(request.params.operationId);
      return { operationId, undoStatus, reverted, conflicts };
    },
  );
}
