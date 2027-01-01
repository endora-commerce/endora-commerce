import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  createCampaignRequestSchema,
  estimateCampaignAudienceRequestSchema,
  updateCampaignRequestSchema,
  setCampaignGroupRequestSchema,
  sendCampaignRequestSchema,
  previewCampaignRequestSchema,
  createSubscriberRequestSchema,
  subscriberListQuerySchema,
  unsubscribeSubscriberRequestSchema,
  createNewsletterTagRequestSchema,
  updateNewsletterTagRequestSchema,
  createNewsletterCustomFieldRequestSchema,
  updateNewsletterCustomFieldRequestSchema,
  createAutomationRequestSchema,
  updateAutomationRequestSchema,
  automationActionRequestSchema,
  putProviderRequestSchema,
  createNewsletterEmailBlockRequestSchema,
  updateNewsletterEmailBlockRequestSchema,
  createNewsletterConsentDefinitionRequestSchema,
  updateNewsletterConsentDefinitionRequestSchema,
  moveNewsletterConsentDefinitionRequestSchema,
  ERROR_CODES,
  type CustomerAccountReadPort,
  type SalesChannelOption,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { z } from 'zod';
import type { NewsletterCampaignService } from './services/campaign.service.js';
import type { NewsletterSubscriberService } from './services/subscriber.service.js';
import type { NewsletterSubscriberAdminService } from './services/subscriber-admin.service.js';
import type { NewsletterTagService } from './services/tag.service.js';
import type { NewsletterCustomFieldService } from './services/custom-field.service.js';
import type { NewsletterAutomationService } from './services/automation.service.js';
import type { NewsletterStatsService } from './services/stats.service.js';
import type { NewsletterProviderAdminService } from './services/provider-admin.service.js';
import type { AdminAuditContext } from './services/provider-admin.types.js';
import type { NewsletterEmailBlockService } from './services/email-block.service.js';
import type { NewsletterConsentDefinitionService } from './services/consent-definition.service.js';

export interface NewsletterAdminDeps {
  campaigns: NewsletterCampaignService;
  subscribers: NewsletterSubscriberService;
  subscriberAdmin: NewsletterSubscriberAdminService;
  customerAccounts: Pick<CustomerAccountReadPort, 'findById'>;
  tags: NewsletterTagService;
  customFields: NewsletterCustomFieldService;
  automations: NewsletterAutomationService;
  stats: NewsletterStatsService;
  providerAdmin: NewsletterProviderAdminService;
  blocks: NewsletterEmailBlockService;
  /** Feature 196 — the consent definitions. */
  consentDefinitions: NewsletterConsentDefinitionService;
  /** Feature 196 — every sales channel, for the consent editor's channel field. */
  salesChannelOptions: () => Promise<SalesChannelOption[]>;
  /** Inactive ones too. */
  channelExists: (salesChannelId: string) => Promise<boolean>;
  languageExists: (code: string) => Promise<boolean>;
  resolveAuditContext: (req: FastifyRequest) => AdminAuditContext;
  requireAdmin: (permission?: string) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

function unknownValue(path: string, issue: string): HttpError {
  return new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `The platform does not have this ${path}.`, [{ path, issue }]);
}

const READ = 'newsletter:read';
const WRITE = 'newsletter:write';

/** Admin newsletter routes (feature 048). All under /api/v1/admin/newsletter. */
export async function registerNewsletterAdminRoutes(
  app: FastifyInstance,
  deps: NewsletterAdminDeps,
): Promise<void> {
  const base = '/api/v1/admin/newsletter';
  const read = { preHandler: deps.requireAdmin(READ) };
  const write = { preHandler: deps.requireAdmin(WRITE) };
  const idOf = (req: FastifyRequest): string => (req.params as { id: string }).id;

  // --- Campaigns ---------------------------------------------------------
  app.get(`${base}/campaigns`, read, async (_req, reply) => reply.send({ data: await deps.campaigns.list() }));
  app.get(`${base}/campaigns/:id`, read, async (req, reply) =>
    reply.send({ data: await deps.campaigns.get(idOf(req)) }),
  );
  app.post(`${base}/campaigns`, write, async (req, reply) =>
    reply.status(201).send({ data: await deps.campaigns.create(createCampaignRequestSchema.parse(req.body)) }),
  );
  app.put(`${base}/campaigns/:id`, write, async (req, reply) =>
    reply.send({ data: await deps.campaigns.update(idOf(req), updateCampaignRequestSchema.parse(req.body)) }),
  );
  app.post(`${base}/campaigns/audience-estimate`, read, async (req, reply) =>
    reply.send({ data: await deps.campaigns.estimateAudience(estimateCampaignAudienceRequestSchema.parse(req.body)) }),
  );
  app.get(`${base}/campaigns/:id/group`, read, async (req, reply) =>
    reply.send({ data: await deps.campaigns.getGroup(idOf(req)) }),
  );
  app.put(`${base}/campaigns/:id/group`, write, async (req, reply) =>
    reply.send({
      data: await deps.campaigns.setGroup(idOf(req), setCampaignGroupRequestSchema.parse(req.body).subscriberIds),
    }),
  );
  app.post(`${base}/campaigns/:id/preview`, read, async (req, reply) => {
    const body = previewCampaignRequestSchema.parse(req.body ?? {});
    return reply.send({ data: await deps.campaigns.preview(idOf(req), body.subscriberId) });
  });
  app.post(`${base}/campaigns/:id/send`, write, async (req, reply) => {
    const body = sendCampaignRequestSchema.parse(req.body);
    const scheduledAt = body.scheduledAt ? new Date(body.scheduledAt) : undefined;
    return reply.send({ data: await deps.campaigns.send(idOf(req), body.expectedVersion, scheduledAt) });
  });
  app.post(`${base}/campaigns/:id/cancel`, write, async (req, reply) => {
    const body = sendCampaignRequestSchema.pick({ expectedVersion: true }).parse(req.body);
    return reply.send({ data: await deps.campaigns.cancel(idOf(req), body.expectedVersion) });
  });
  app.get(`${base}/campaigns/:id/stats`, read, async (req, reply) =>
    reply.send({ data: await deps.stats.campaignStats(idOf(req)) }),
  );

  // --- Subscribers -------------------------------------------------------
  app.get(`${base}/subscribers`, read, async (req, reply) => {
    const query = subscriberListQuerySchema.parse(req.query);
    return reply.send({ data: await deps.subscriberAdmin.list(query) });
  });
  app.get(`${base}/subscribers/export`, { ...read, config: { streamingResponse: true } }, async (req, reply) => {
    const query = subscriberListQuerySchema.partial().parse(req.query);
    const csv = await deps.subscriberAdmin.exportCsv(query);
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="newsletter-subscribers.csv"');
    return reply.send(csv);
  });
  app.get(`${base}/accounts/:customerAccountId/subscriptions`, read, async (req, reply) => {
    const { customerAccountId } = req.params as { customerAccountId: string };
    const account = await deps.customerAccounts.findById(customerAccountId);
    if (!account) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer not found.');
    return reply.send({ data: await deps.subscriberAdmin.forAccount(account) });
  });
  app.get(`${base}/subscribers/:id`, read, async (req, reply) =>
    reply.send({ data: await deps.subscriberAdmin.getDetail(idOf(req)) }),
  );
  // Issue #3755 — asked by the delete dialog before the operator confirms; on the delete's own code.
  app.get(`${base}/subscribers/:id/deletion-proof`, write, async (req, reply) =>
    reply.send({ data: await deps.subscriberAdmin.deletionProof(idOf(req)) }),
  );
  app.post(`${base}/subscribers`, write, async (req, reply) => {
    // Feature 196 (FR-023) — the operator attests a consent obtained
    // elsewhere: the given codes are recorded, in the platform default
    // language, and the required set is not enforced.
    const body = createSubscriberRequestSchema.parse(req.body);
    // Both are kept as facts about the subscriber and the consents, so a channel
    // or a language the platform does not have is refused.
    if (body.salesChannelId && !(await deps.channelExists(body.salesChannelId))) throw unknownValue('salesChannelId', 'unknown_channel');
    if (body.language && !(await deps.languageExists(body.language))) throw unknownValue('language', 'unknown_language');
    const result = await deps.subscribers.subscribe({
      email: body.email,
      salesChannelId: body.salesChannelId ?? null,
      source: body.source ?? 'api',
      ...(body.language ? { language: body.language } : {}),
      entry: 'operator',
      ...(body.tags ? { tags: body.tags } : {}),
      ...(body.customFields ? { customFields: body.customFields } : {}),
      consents: {
        codes: body.consents ?? [],
        source: body.source === 'admin' ? 'admin' : 'api',
        enforce: false,
      },
    });
    return reply.status(201).send({ data: result });
  });
  app.post(`${base}/subscribers/:id/unsubscribe`, write, async (req, reply) => {
    const body = unsubscribeSubscriberRequestSchema.parse(req.body);
    await deps.subscribers.unsubscribe(idOf(req), body.reason);
    return reply.send({ data: await deps.subscriberAdmin.getDetail(idOf(req)) });
  });
  app.post(`${base}/subscribers/:id/deactivate`, write, async (req, reply) => {
    const body = z.object({ expectedVersion: z.number().int() }).parse(req.body);
    return reply.send({ data: await deps.subscriberAdmin.deactivate(idOf(req), body.expectedVersion) });
  });
  app.delete(`${base}/subscribers/:id`, write, async (req, reply) => {
    await deps.subscriberAdmin.remove(idOf(req));
    return reply.status(204).send();
  });

  // --- Consent definitions (feature 196) ---------------------------------
  // The channel field's options under this module's own read code, as the
  // delivery and payment method screens have theirs: an operator who may manage
  // consents need not hold `sales_channels:read` to see where one applies.
  app.get(`${base}/sales-channels`, read, async (_req, reply) =>
    reply.send({ data: await deps.salesChannelOptions() }),
  );
  app.get(`${base}/consents`, read, async (_req, reply) =>
    reply.send({ data: await deps.consentDefinitions.list() }),
  );
  app.get(`${base}/consents/:id`, read, async (req, reply) =>
    reply.send({ data: await deps.consentDefinitions.get(idOf(req)) }),
  );
  app.post(`${base}/consents`, write, async (req, reply) =>
    reply.status(201).send({
      data: await deps.consentDefinitions.create(createNewsletterConsentDefinitionRequestSchema.parse(req.body)),
    }),
  );
  app.patch(`${base}/consents/:id`, write, async (req, reply) =>
    reply.send({
      data: await deps.consentDefinitions.update(
        idOf(req),
        updateNewsletterConsentDefinitionRequestSchema.parse(req.body),
      ),
    }),
  );
  app.post(`${base}/consents/:id/move`, write, async (req, reply) =>
    reply.send({
      data: await deps.consentDefinitions.move(idOf(req), moveNewsletterConsentDefinitionRequestSchema.parse(req.body)),
    }),
  );
  app.delete(`${base}/consents/:id`, write, async (req, reply) => {
    await deps.consentDefinitions.delete(idOf(req));
    return reply.status(204).send();
  });

  // --- Tags --------------------------------------------------------------
  app.get(`${base}/tags`, read, async (_req, reply) => reply.send({ data: { items: await deps.tags.list() } }));
  app.post(`${base}/tags`, write, async (req, reply) =>
    reply.status(201).send({ data: await deps.tags.create(createNewsletterTagRequestSchema.parse(req.body)) }),
  );
  app.patch(`${base}/tags/:id`, write, async (req, reply) =>
    reply.send({ data: await deps.tags.update(idOf(req), updateNewsletterTagRequestSchema.parse(req.body)) }),
  );
  app.delete(`${base}/tags/:id`, write, async (req, reply) => {
    await deps.tags.remove(idOf(req));
    return reply.status(204).send();
  });

  // --- Custom fields -----------------------------------------------------
  app.get(`${base}/custom-fields`, read, async (_req, reply) =>
    reply.send({ data: { items: await deps.customFields.list() } }),
  );
  app.post(`${base}/custom-fields`, write, async (req, reply) =>
    reply
      .status(201)
      .send({ data: await deps.customFields.create(createNewsletterCustomFieldRequestSchema.parse(req.body)) }),
  );
  app.patch(`${base}/custom-fields/:id`, write, async (req, reply) =>
    reply.send({
      data: await deps.customFields.update(idOf(req), updateNewsletterCustomFieldRequestSchema.parse(req.body)),
    }),
  );
  app.delete(`${base}/custom-fields/:id`, write, async (req, reply) => {
    await deps.customFields.remove(idOf(req));
    return reply.status(204).send();
  });

  // --- Automations -------------------------------------------------------
  app.get(`${base}/automations`, read, async (_req, reply) =>
    reply.send({ data: await deps.automations.list() }),
  );
  app.get(`${base}/automations/:id`, read, async (req, reply) =>
    reply.send({ data: await deps.automations.get(idOf(req)) }),
  );
  app.post(`${base}/automations`, write, async (req, reply) =>
    reply.status(201).send({ data: await deps.automations.create(createAutomationRequestSchema.parse(req.body)) }),
  );
  app.put(`${base}/automations/:id`, write, async (req, reply) =>
    reply.send({ data: await deps.automations.update(idOf(req), updateAutomationRequestSchema.parse(req.body)) }),
  );
  app.post(`${base}/automations/:id/activate`, write, async (req, reply) =>
    reply.send({
      data: await deps.automations.activate(idOf(req), automationActionRequestSchema.parse(req.body).expectedVersion),
    }),
  );
  app.post(`${base}/automations/:id/pause`, write, async (req, reply) =>
    reply.send({
      data: await deps.automations.pause(idOf(req), automationActionRequestSchema.parse(req.body).expectedVersion),
    }),
  );

  // --- Sending provider --------------------------------------------------
  app.get(`${base}/provider`, read, async (_req, reply) =>
    reply.send({ data: await deps.providerAdmin.getConfig() }),
  );
  app.put(`${base}/provider`, write, async (req, reply) => {
    const body = putProviderRequestSchema.parse(req.body);
    return reply.send({ data: await deps.providerAdmin.putConfig(body, deps.resolveAuditContext(req)) });
  });
  app.post(`${base}/provider/test`, write, async (_req, reply) =>
    reply.send({ data: await deps.providerAdmin.test() }),
  );

  // --- Reusable email blocks ---------------------------------------------
  app.get(`${base}/blocks`, read, async (_req, reply) =>
    reply.send({ data: { items: await deps.blocks.list() } }),
  );
  app.get(`${base}/blocks/:id`, read, async (req, reply) =>
    reply.send({ data: await deps.blocks.get(idOf(req)) }),
  );
  app.post(`${base}/blocks`, write, async (req, reply) =>
    reply.status(201).send({ data: await deps.blocks.create(createNewsletterEmailBlockRequestSchema.parse(req.body)) }),
  );
  app.put(`${base}/blocks/:id`, write, async (req, reply) =>
    reply.send({ data: await deps.blocks.update(idOf(req), updateNewsletterEmailBlockRequestSchema.parse(req.body)) }),
  );
  app.delete(`${base}/blocks/:id`, write, async (req, reply) => {
    await deps.blocks.remove(idOf(req));
    return reply.status(204).send();
  });
}
