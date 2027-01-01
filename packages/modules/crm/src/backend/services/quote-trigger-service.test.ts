import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { QuoteTriggerService } from './quote-trigger-service.js';

const QUOTE = '00000000-0000-4000-8000-0000000000a1';
const OPP = '00000000-0000-4000-8000-0000000000b1';

/**
 * `specs/209-quote-led-crm/` research R-06 — a trigger's move the workflow refuses is recorded as
 * `skipped` once. The same refusal asked again (the sweep's catch-up asks every tick) writes no
 * second row and logs nothing; a different refusal is a new fact and is recorded and logged.
 */
function service(latest: { outcome: string; target_status_code: string; detail: string } | null) {
  const execute = vi.fn(async (sql: string) => {
    if (/order by "occurred_at" desc/.test(sql)) return latest ? [latest] : [];
    return []; // no settled outcome
  });
  const findOne = vi.fn(async (entity: { name: string }) => {
    switch (entity.name) {
      case 'CrmQuoteOpportunity':
        return { state: 'created', opportunityId: OPP, quoteRequestId: QUOTE };
      case 'CrmOpportunity':
        return { id: OPP, statusCode: 'new', closedAt: null, closedKind: null };
      default:
        return { triggerCode: 'contract_signed', opportunityStatusCode: 'proposal' };
    }
  });
  const run = vi.fn(async () => true);
  const error = vi.fn();
  const triggers = new QuoteTriggerService({
    emFactory: () => ({ execute, findOne }) as never,
    commandBus: { run } as never,
    settings: { get: async () => true } as never,
    transitions: {
      apply: async () => {
        throw new HttpError(422, 'CRM_INVALID_TRANSITION', 'no edge');
      },
    },
    defaultLanguage: async () => 'en',
    translate: async (moduleId, key) => `${moduleId}.${key}`,
    log: { error },
  });
  return { triggers, run, error };
}

describe('QuoteTriggerService — a refused move', () => {
  it('is recorded as skipped and logged in full the first time', async () => {
    const { triggers, run, error } = service(null);
    await expect(triggers.fire(QUOTE, 'contract_signed')).resolves.toMatchObject({
      outcome: 'skipped',
      code: 'CRM_INVALID_TRANSITION',
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(HttpError), code: 'CRM_INVALID_TRANSITION', to: 'proposal' }),
      expect.stringContaining('recorded as skipped'),
    );
  });

  it('repeated identically, answers skipped and writes and logs nothing', async () => {
    const { triggers, run, error } = service({ outcome: 'skipped', target_status_code: 'proposal', detail: 'CRM_INVALID_TRANSITION' });
    await expect(triggers.fire(QUOTE, 'contract_signed')).resolves.toEqual({
      outcome: 'skipped',
      opportunityId: OPP,
      code: 'CRM_INVALID_TRANSITION',
    });
    expect(run).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('refused for another reason, or toward another stage, is a new fact', async () => {
    for (const latest of [
      { outcome: 'skipped', target_status_code: 'proposal', detail: 'CRM_TRANSITION_GUARD_REFUSED' },
      { outcome: 'skipped', target_status_code: 'qualified', detail: 'CRM_INVALID_TRANSITION' },
    ]) {
      const { triggers, run, error } = service(latest);
      await triggers.fire(QUOTE, 'contract_signed');
      expect(run).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledTimes(1);
    }
  });
});

/**
 * Issue #2605 — a built-in trigger's reason sentence is written in the platform default language's
 * translation language, any language enabled on the Languages screen, read from this module's
 * bundle so an override applies; a language that is not enabled reads as English.
 */
describe('QuoteTriggerService — the reason sentence', () => {
  let unregister: (() => void) | undefined;
  afterEach(() => {
    unregister?.();
    unregister = undefined;
  });

  function moving(defaultLanguage: string | null) {
    const reasons: Array<string | null> = [];
    const asked: string[] = [];
    const findOne = vi.fn(async (entity: { name: string }) => {
      switch (entity.name) {
        case 'CrmQuoteOpportunity':
          return { state: 'created', opportunityId: OPP, quoteRequestId: QUOTE };
        case 'CrmOpportunity':
          return { id: OPP, statusCode: 'new', closedAt: null, closedKind: null };
        default:
          return { triggerCode: 'expired', opportunityStatusCode: 'lost' };
      }
    });
    const triggers = new QuoteTriggerService({
      emFactory: () => ({ execute: async () => [], findOne }) as never,
      commandBus: { run: async () => true } as never,
      settings: { get: async () => true } as never,
      transitions: {
        apply: async (_id: string, _to: string, input: { reason?: string | null }) => {
          reasons.push(input.reason ?? null);
          return undefined as never;
        },
      } as never,
      defaultLanguage: async () => defaultLanguage,
      translate: async (moduleId: string, key: string, language: string) => {
        asked.push(language);
        return language === 'de' && key === 'quoteLed.trigger.expired.reason' ? 'Das Angebot ist abgelaufen.' : `${moduleId}.${key}`;
      },
      log: { error: vi.fn() },
    });
    return { triggers, reasons, asked };
  }

  it('is German for a German default language that is enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { triggers, reasons, asked } = moving('de-DE');
    await expect(triggers.fire(QUOTE, 'expired')).resolves.toMatchObject({ outcome: 'applied' });
    expect(asked).toEqual(['de']);
    expect(reasons).toEqual(['Das Angebot ist abgelaufen.']);
  });

  it('is English for a default language that is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const { triggers, reasons, asked } = moving('de-DE');
    await triggers.fire(QUOTE, 'expired');
    expect(asked).toEqual(['en']);
    expect(reasons).toEqual(['The quote expired.']);
  });
});
