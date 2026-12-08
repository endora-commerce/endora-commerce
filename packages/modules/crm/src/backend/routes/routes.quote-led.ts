import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  BUILT_IN_QUOTE_TRIGGERS,
  ERROR_CODES,
  SetQuoteTriggerMappingsRequestSchema,
  SupportedAdminLanguageSchema,
  type QuoteTriggerMappings,
  type SupportedAdminLanguage,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { QuoteTriggerRegistry } from '../services/quote-trigger-registry.js';
import type { WorkflowConfigService } from '../services/workflow-config-service.js';
import type { WorkflowReadService } from '../services/workflow-read-service.js';

export interface QuoteLedRoutesDeps {
  requireAdmin: RequireAdminFactory;
  workflowReadService: Pick<WorkflowReadService, 'quoteTriggerMappings'>;
  workflowConfigService: Pick<WorkflowConfigService, 'setQuoteTriggerMappings'>;
  registry: Pick<QuoteTriggerRegistry, 'list' | 'has'>;
  /** Whether quote-led mode is on, asked per request. */
  isQuoteLedMode: () => Promise<boolean>;
  /** Whether `quote_requests` is effectively present. */
  quoteRequestsPresent: () => boolean;
  /** `adminI18nService.translate`; a label it cannot answer reads as the trigger's code. */
  translate: (moduleId: string, key: string, language: SupportedAdminLanguage) => Promise<string>;
}

const languageQuerySchema = z.object({ language: SupportedAdminLanguageSchema.optional() });

/**
 * The quote trigger mapping (`specs/203-quote-led-crm/` contracts/admin-api.md §2). Both routes
 * answer 409 `CRM_QUOTE_LED_OFF` while the mode is off, or while `quote_requests` is absent
 * (`details.reason = 'quote_requests_absent'`). The GET seeds nothing: seeding runs on the
 * settings change and in the sweep.
 */
export async function registerCrmQuoteLedRoutes(app: FastifyInstance, deps: QuoteLedRoutesDeps): Promise<void> {
  const assertOn = async () => {
    if (!deps.quoteRequestsPresent()) {
      throw new HttpError(
        409,
        ERROR_CODES.CRM_QUOTE_LED_OFF,
        'Quote-led mode needs the Quote Requests module, which is not installed.',
        { reason: 'quote_requests_absent' },
      );
    }
    if (!(await deps.isQuoteLedMode())) {
      throw new HttpError(409, ERROR_CODES.CRM_QUOTE_LED_OFF, 'Quote-led mode is off.', { reason: 'mode_off' });
    }
  };

  const answer = async (language: SupportedAdminLanguage): Promise<{ data: QuoteTriggerMappings }> => {
    const builtIn = new Set<string>(BUILT_IN_QUOTE_TRIGGERS);
    const triggers = [];
    for (const trigger of deps.registry.list()) {
      let label = trigger.code;
      try {
        const text = await deps.translate(trigger.ownerModuleId, trigger.labelKey, language);
        if (text && text !== `${trigger.ownerModuleId}.${trigger.labelKey}`) label = text;
      } catch {
        // The code is the answer to an unreachable bundle.
      }
      triggers.push({ code: trigger.code, label, owner: trigger.ownerModuleId, builtIn: builtIn.has(trigger.code) });
    }
    return { data: { triggers, mappings: await deps.workflowReadService.quoteTriggerMappings() } };
  };

  app.get(
    '/api/v1/admin/crm/quote-trigger-mappings',
    { preHandler: deps.requireAdmin('crm:configure') },
    async (request) => {
      await assertOn();
      return answer(languageQuerySchema.parse(request.query).language ?? 'en');
    },
  );

  app.put(
    '/api/v1/admin/crm/quote-trigger-mappings',
    {
      preHandler: deps.requireAdmin('crm:configure'),
      schema: { body: SetQuoteTriggerMappingsRequestSchema },
    },
    async (request) => {
      await assertOn();
      await deps.workflowConfigService.setQuoteTriggerMappings(
        SetQuoteTriggerMappingsRequestSchema.parse(request.body),
        (code) => deps.registry.has(code),
      );
      return answer(languageQuerySchema.parse(request.query).language ?? 'en');
    },
  );
}
