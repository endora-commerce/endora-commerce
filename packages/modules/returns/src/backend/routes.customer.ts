import type { FastifyInstance, FastifyRequest, RouteShorthandOptions } from 'fastify';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import { HttpError, productAudienceOf } from '@endora-commerce/platform/http';
import {
  ERROR_CODES,
  returnFormConfigQuerySchema,
  type ReturnFormConfig,
  createReturnCaseRequestSchema,
  customerAddCommentRequestSchema,
  organizationPermissionPreHandler,
  selectReturnDeliveryMethodRequestSchema,
  submitWithdrawalRequestSchema,
  type OrganizationPermissionGuardRequest,
  type OrganizationPermissionPort,
} from '@endora-commerce/contracts';
import type { ReturnCustomerContext } from './services/return-case-scope.js';
import type { ReturnCaseService } from './services/return-case-service.js';
import type { ReturnCommentService } from './services/return-comment-service.js';
import type { ReturnDeliveryMethodService } from './services/return-delivery-method-service.js';
import type { ReturnReasonService } from './services/return-reason-service.js';
import type { ReturnAttachmentService } from './services/return-attachment-service.js';
import { sendAttachment } from './attachment-response.js';
import { registerReturnsUploadRoutes } from './routes.uploads.js';

/**
 * The organization permission that opens a return or a complaint
 * (`specs/170-organization-roles/` FR-052, OR-11). Declared in this module's
 * manifest; *Member* holds it by default.
 */
const RETURNS_CREATE = 'returns.create';

/**
 * Returns customer (storefront) routes — feature 046 (US1, US4, US6). All
 * endpoints require an authenticated customer.
 *
 * Since `specs/170-organization-roles/` (OR-11, research R-41) the buyer's
 * reach follows their organization role:
 *
 *   - `POST /api/v1/returns` needs `returns.create`, judged by a pre-handler
 *     before the body reaches the handler — so before any order is read
 *     (FR-052) — and then the order must be one the buyer may read, which is
 *     `orders`' rule (FR-054);
 *   - `GET /api/v1/orders/:orderId/returnable` is a read and needs no code; the
 *     order is judged the same way;
 *   - `GET /api/v1/returns` and `GET /api/v1/returns/:id` answer the buyer's
 *     own cases, or the Organization's with `returns.view_organization`
 *     (FR-053, `ReturnCaseScope`);
 *   - the follow-up actions — comments, attachments, the delivery method,
 *     cancelling — stay the filer's, keyed on `customer_account_id` in their
 *     services, and need no code (FR-052, Q-R2 = A).
 */
export interface ReturnsCustomerRoutesDeps {
  caseService: ReturnCaseService;
  commentService: ReturnCommentService;
  deliveryMethodService: ReturnDeliveryMethodService;
  reasonService: ReturnReasonService;
  attachmentService: ReturnAttachmentService;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  resolveCustomerAccountId: (req: FastifyRequest) => string;
  /** `organizations`' permission port, read per request through this thunk. */
  organizationPermissions: () => OrganizationPermissionPort;
  /** What the returns form needs for a channel and language (180 §C1). */
  formConfig: (input: {
    salesChannelId: string;
    language: string;
    kind: 'return' | 'complaint';
    orderId: string | undefined;
    customer: ReturnCustomerContext;
  }) => Promise<ReturnFormConfig>;
}

/**
 * The buyer as the case service judges them: the account the composition
 * resolves, and the Organization and role the request's customer actor
 * carries (`organizationRoleId` saves the port a read, research R-15).
 *
 * `request.actor` is `@endora-commerce/platform/http`'s declaration-merging
 * augmentation, read structurally here as `organizationPermissionPreHandler`
 * reads it.
 */
function customerContextOf(
  request: FastifyRequest,
  resolveCustomerAccountId: (req: FastifyRequest) => string,
): ReturnCustomerContext {
  const customerAccountId = resolveCustomerAccountId(request);
  const actor = (request as unknown as Partial<OrganizationPermissionGuardRequest>).actor;
  if (actor?.kind !== 'customer') return { customerAccountId, organizationId: null, organizationRoleId: null };
  return {
    customerAccountId,
    organizationId: actor.organizationId || null,
    organizationRoleId: actor.organizationRoleId ?? null,
    supportSession: isSupportSession(request),
  };
}

/** Whether an administrator is signed in as the customer. */
function isSupportSession(request: FastifyRequest): boolean {
  const actor = (request as unknown as { actor?: { kind: string; impersonatorAdminUserId?: string | null } }).actor;
  return actor?.kind === 'customer' && actor.impersonatorAdminUserId != null;
}

/** Confirmations of a withdrawal per account and hour: each mails an address the caller typed. */
export const WITHDRAWAL_RATE_LIMIT_MAX = 10;

/**
 * Issue #905 (owner ruling of 2026-12-29) — whether a confirmation is a repetition of the account's
 * own statement, which the limit lets through: a consumer who lost the answer and tries again gets
 * their statement back however often, and a repetition mails nobody, which is what the limit is for.
 *
 * Only the authenticated account's own submission matches: the same `submissionId` filed by this
 * account, for this order, with the same content — the digest the replay itself is answered by.
 * Anything else is counted as before: another account's id, another order, other content, a body
 * that is no statement, or a check that fails. So the limit answers nothing about anybody else's ids:
 * whether a request was let through says only what the account already knows of its own statement,
 * and another account's id is counted and answered exactly as it was before.
 */
export function withdrawalReplayOutsideLimit(
  caseService: Pick<ReturnCaseService, 'isOwnRepeatedWithdrawal'>,
  accountOf: (request: FastifyRequest) => string,
): (request: FastifyRequest) => Promise<boolean> {
  return async (request) => {
    try {
      const parsed = submitWithdrawalRequestSchema.safeParse(request.body);
      const orderId = (request.params as { orderId?: unknown } | undefined)?.orderId;
      if (!parsed.success || typeof orderId !== 'string') return false;
      return await caseService.isOwnRepeatedWithdrawal(orderId, parsed.data, accountOf(request));
    } catch {
      return false;
    }
  };
}

/**
 * Route options with that limit, read by `@fastify/rate-limit` from `config` and typed here as in
 * `routes.guest.ts`. Counted after the customer guard, so a refused caller uses up nothing of the
 * account's, and refused with the time to try again. A repetition of the account's own statement is
 * not counted ({@link withdrawalReplayOutsideLimit}).
 */
function withdrawalRateLimited(
  accountOf: (request: FastifyRequest) => string,
  replay: (request: FastifyRequest) => Promise<boolean>,
): RouteShorthandOptions {
  return {
    config: {
      rateLimit: {
        max: WITHDRAWAL_RATE_LIMIT_MAX,
        timeWindow: '1 hour',
        hook: 'preHandler',
        keyGenerator: (request: FastifyRequest): string => `returns-withdrawal:${accountOf(request)}`,
        allowList: (request: FastifyRequest): Promise<boolean> => replay(request),
        errorResponseBuilder: (_request: FastifyRequest, limit: { ttl: number }): Error => {
          const minutes = Math.max(1, Math.ceil(limit.ttl / 60_000));
          return new HttpError(
            429,
            ERROR_CODES.RETURN_WITHDRAWAL_RATE_LIMITED,
            `Too many confirmations of a withdrawal from this account. Try again in ${minutes} min.`,
            { minutes },
          );
        },
      },
    },
  } as unknown as RouteShorthandOptions;
}

export async function registerReturnsCustomerRoutes(
  app: FastifyInstance,
  deps: ReturnsCustomerRoutesDeps,
): Promise<void> {
  const {
    caseService,
    commentService,
    deliveryMethodService,
    reasonService,
    attachmentService,
    requireCustomer,
    resolveCustomerAccountId,
  } = deps;
  const requireReturnsCreate = organizationPermissionPreHandler(deps.organizationPermissions, RETURNS_CREATE);
  const createsReturns = [
    requireCustomer,
    (request: FastifyRequest) => requireReturnsCreate(request as unknown as OrganizationPermissionGuardRequest),
  ];

  app.get<{ Querystring: { kind?: 'return' | 'complaint' } }>(
    '/api/v1/returns/reasons',
    { preHandler: requireCustomer },
    async (request) => {
      const data = await reasonService.listActive(request.query.kind);
      return { data };
    },
  );

  app.get<{ Params: { orderId: string } }>(
    '/api/v1/orders/:orderId/returnable',
    { preHandler: requireCustomer },
    async (request) => {
      const data = await caseService.getReturnable(
        request.params.orderId,
        customerContextOf(request, resolveCustomerAccountId),
      );
      return { data };
    },
  );

  // Issue #905 (design §5.2, §5.3) — the consumer's withdrawal function. Only the account that
  // placed the order reaches either; no organization permission is asked, because the right is the
  // consumer's and outlives a conversion to a company account.
  app.get<{ Params: { orderId: string } }>(
    '/api/v1/orders/:orderId/withdrawal',
    { preHandler: requireCustomer },
    async (request) => {
      const data = await caseService.withdrawalAvailability(
        request.params.orderId,
        customerContextOf(request, resolveCustomerAccountId),
        await request.responseLanguage(),
      );
      return { data };
    },
  );

  app.post<{ Params: { orderId: string } }>(
    '/api/v1/orders/:orderId/withdrawal',
    { ...withdrawalRateLimited(resolveCustomerAccountId, withdrawalReplayOutsideLimit(caseService, resolveCustomerAccountId)), preHandler: requireCustomer, schema: { body: submitWithdrawalRequestSchema } },
    async (request, reply) => {
      const channel = getResolvedChannel(request);
      const filed = await caseService.submitWithdrawal(
        request.params.orderId,
        submitWithdrawalRequestSchema.parse(request.body),
        customerContextOf(request, resolveCustomerAccountId),
        {
          channel: { id: channel.id, defaultCurrency: channel.defaultCurrency },
          language: await request.responseLanguage(),
          audience: productAudienceOf(request),
        },
      );
      // A repeated `submissionId` answers the statement already received.
      reply.status(filed.created ? 201 : 200);
      return { data: filed.result };
    },
  );

  // 180 §C1 (research R-21) — the channel and the language are the request's.
  app.get('/api/v1/returns/form-config', { preHandler: requireCustomer, schema: { querystring: returnFormConfigQuerySchema } }, async (request) => {
    const query = returnFormConfigQuerySchema.parse(request.query);
    const data = await deps.formConfig({
      salesChannelId: getResolvedChannel(request).id,
      language: await request.responseLanguage(),
      kind: query.kind ?? 'complaint',
      orderId: query.orderId,
      customer: customerContextOf(request, resolveCustomerAccountId),
    });
    return { data };
  });

  app.get('/api/v1/returns', { preHandler: requireCustomer }, async (request) => {
    // The status label is in the request's language, as every customer read here is.
    const data = await caseService.listForCustomer(
      customerContextOf(request, resolveCustomerAccountId),
      await request.responseLanguage(),
    );
    return { data };
  });

  app.get<{ Params: { id: string } }>(
    '/api/v1/returns/:id',
    { preHandler: requireCustomer },
    async (request) => {
      const { id } = request.params;
      const language = await request.responseLanguage();
      const data = await caseService.withOwnCase(id, customerContextOf(request, resolveCustomerAccountId), (customer) =>
        caseService.getForCustomer(id, customer, language),
      );
      return { data };
    },
  );

  app.post(
    '/api/v1/returns',
    { preHandler: createsReturns, schema: { body: createReturnCaseRequestSchema } },
    async (request, reply) => {
      const body = createReturnCaseRequestSchema.parse(request.body);
      // The channel, the language and the audience are the request's, never the
      // body's (180 Principles XI, XII; customer-api.md §C3).
      const channel = getResolvedChannel(request);
      const filed = await caseService.createCase(body, customerContextOf(request, resolveCustomerAccountId), {
        channel: { id: channel.id, defaultCurrency: channel.defaultCurrency },
        language: await request.responseLanguage(),
        audience: productAudienceOf(request),
      });
      // A repeated submission key answers the case already filed (research R-18).
      reply.status(filed.created ? 201 : 200);
      return { data: filed.detail };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/returns/:id/comments',
    { preHandler: requireCustomer, schema: { body: customerAddCommentRequestSchema } },
    async (request, reply) => {
      const { id } = request.params;
      const body = customerAddCommentRequestSchema.parse(request.body);
      const data = await caseService.withOwnCase(id, customerContextOf(request, resolveCustomerAccountId), (customer) =>
        commentService.addByCustomer(id, customer.customerAccountId, body),
      );
      reply.status(201);
      return { data };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/returns/:id/select-delivery-method',
    { preHandler: requireCustomer, schema: { body: selectReturnDeliveryMethodRequestSchema } },
    async (request) => {
      const { id } = request.params;
      const body = selectReturnDeliveryMethodRequestSchema.parse(request.body);
      const data = await caseService.withOwnCase(id, customerContextOf(request, resolveCustomerAccountId), (customer) =>
        deliveryMethodService.selectForCase(id, customer.customerAccountId, body.returnDeliveryMethodId),
      );
      return { data };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/returns/:id/cancel',
    { preHandler: requireCustomer },
    async (request) => {
      const { id } = request.params;
      const language = await request.responseLanguage();
      const data = await caseService.withOwnCase(id, customerContextOf(request, resolveCustomerAccountId), (customer) =>
        caseService.cancelByCustomer(id, customer.customerAccountId, language, isSupportSession(request)),
      );
      return { data };
    },
  );

  // --- Attachments (`specs/180-off-platform-complaints/` §C2, §C4, §C5) -------
  await registerReturnsUploadRoutes(app, {
    attachmentService,
    requireCustomer,
    createsReturns,
    customerContextOf: (request) => customerContextOf(request, resolveCustomerAccountId),
    withOwnCase: (id, customer, run) => caseService.withOwnCase(id, customer, run),
  });

  app.get<{ Params: { id: string; attachmentId: string } }>(
    '/api/v1/returns/:id/attachments/:attachmentId/file',
    { preHandler: requireCustomer },
    async (request, reply) => {
      const { id, attachmentId } = request.params;
      const served = await caseService.withOwnCase(id, customerContextOf(request, resolveCustomerAccountId), (customer) =>
        attachmentService.openForCustomer(id, attachmentId, customer),
      );
      return sendAttachment(reply, served, { inlineImages: false });
    },
  );
}
