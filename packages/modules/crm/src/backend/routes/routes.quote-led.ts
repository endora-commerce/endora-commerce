import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  BUILT_IN_QUOTE_TRIGGERS,
  ERROR_CODES,
  isUuidShape,
  SetQuoteTriggerMappingsRequestSchema,
  type QuoteLedPairing,
  type QuoteTriggerMappings,
  TranslationLanguageSchema,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { isEnabledTranslationLanguage, type RequireAdminFactory } from '@endora-commerce/platform/kernel';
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
  /** Whether the caller may read Quote Requests (`rfqs:read` or `rfqs:handle`, research R-14 H-14; issue #3238). */
  mayReadQuoteRequests: () => Promise<boolean>;
  /** Whether the caller sees the quote — `quoteRequestReadPort.findById` under their scope. */
  seesQuoteRequest: (quoteRequestId: string) => Promise<boolean>;
  /** The quote's pairing row, and a classic link to it (pre-mode, hole H-10). */
  pairingOf: (
    quoteRequestId: string,
  ) => Promise<{ state: Exclude<QuoteLedPairing['state'], 'off' | 'none'>; opportunityId: string | null } | null>;
  classicOpportunityOf: (quoteRequestId: string) => Promise<string | null>;
  /** `adminI18nService.translate`; a label it cannot answer reads as the trigger's code. */
  translate: (moduleId: string, key: string, language: TranslationLanguage) => Promise<string>;
}

/**
 * Any **enabled** translation language (spec 206), by the bundle route's rule: one that is not
 * enabled is 400 `VALIDATION_FAILED`. Read per request — the set moves when an operator activates
 * a language.
 */
const languageQuerySchema = z.object({
  language: TranslationLanguageSchema.refine(isEnabledTranslationLanguage, {
    message: 'language is not an enabled translation language',
  }).optional(),
});

/**
 * The quote trigger mapping (`specs/209-quote-led-crm/` contracts/admin-api.md §2). Both routes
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

  const answer = async (language: TranslationLanguage): Promise<{ data: QuoteTriggerMappings }> => {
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

  // `specs/209-quote-led-crm/` contracts/admin-api.md §1 (research R-09) — what the quote page
  // asks before it draws its CRM tabs. The quote is read first under the caller's own scope; a
  // quote they cannot see, or a caller without the quote desk's read code, is 404 — the same as
  // one that does not exist.
  app.get<{ Params: { quoteRequestId: string } }>(
    '/api/v1/admin/crm/quote-requests/:quoteRequestId/pairing',
    { preHandler: deps.requireAdmin('crm:read') },
    async (request): Promise<{ data: QuoteLedPairing }> => {
      const { quoteRequestId } = request.params;
      if (!deps.quoteRequestsPresent() || !(await deps.isQuoteLedMode())) return { data: { state: 'off' } };
      const notFound = () => new HttpError(404, ERROR_CODES.CRM_DOCUMENT_NOT_FOUND, 'Quote request not found.');
      if (!isUuidShape(quoteRequestId) || !(await deps.mayReadQuoteRequests())) throw notFound();
      if (!(await deps.seesQuoteRequest(quoteRequestId))) throw notFound();
      const pairing = await deps.pairingOf(quoteRequestId);
      if (pairing) {
        return { data: { state: pairing.state, ...(pairing.opportunityId ? { opportunityId: pairing.opportunityId } : {}) } };
      }
      const classic = await deps.classicOpportunityOf(quoteRequestId);
      return { data: classic ? { state: 'none', opportunityId: classic, legacy: true } : { state: 'none' } };
    },
  );

  app.get(
    '/api/v1/admin/crm/quote-trigger-mappings',
    { preHandler: deps.requireAdmin('crm:configure') },
    async (request) => {
      const language = languageQuerySchema.parse(request.query).language ?? 'en';
      await assertOn();
      return answer(language);
    },
  );

  app.put(
    '/api/v1/admin/crm/quote-trigger-mappings',
    {
      preHandler: deps.requireAdmin('crm:configure'),
      schema: { body: SetQuoteTriggerMappingsRequestSchema },
    },
    async (request) => {
      // The language is checked before anything is written, so a refused one changes nothing.
      const language = languageQuerySchema.parse(request.query).language ?? 'en';
      await assertOn();
      await deps.workflowConfigService.setQuoteTriggerMappings(
        SetQuoteTriggerMappingsRequestSchema.parse(request.body),
        (code) => deps.registry.has(code),
      );
      return answer(language);
    },
  );
}
