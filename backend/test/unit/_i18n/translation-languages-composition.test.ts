import { EventEmitter } from 'node:events';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LANGUAGE_CHANGED_EVENT, type LanguageRecord } from '@endora-commerce/contracts';
import { composeErrorEnvelopeOptions, registryCache } from '@endora-commerce/platform/composition';
import { composeI18n, type ComposedI18n } from '../../helpers/i18n-override-composition.js';

/**
 * Spec 206, T013 (FR-007, FR-010, FR-014) — the composed `_i18n` keeps the
 * translation-language set current and hands it to the platform's request
 * language ladder.
 *
 *   - at boot it reads `languageReadPort.listActive()` once;
 *   - on `languages.changed` (`LANGUAGE_CHANGED_EVENT`, emitted by `languages`
 *     after any write) it reads it again — subscribed through `ctx.subscribe`,
 *     so the subscription is gated like every other;
 *   - it registers the set with the kernel
 *     (`registerTranslationLanguageProvider`), so `normalise` in
 *     `request-language.ts` — and through it every error envelope — answers in
 *     an enabled language. Observed here through `composeErrorEnvelopeOptions`,
 *     the one assembly both roots use, rather than by naming the kernel seam.
 *
 * No database and no Redis server: the reconcile has no registry to walk, and
 * the two Redis handles are inert stand-ins.
 */

function languageRow(code: string, nativeLabel: string): LanguageRecord {
  return {
    code,
    label: nativeLabel,
    nativeLabel,
    isRtl: false,
    fallbackCode: null,
    isDefault: false,
    isActive: true,
    sortOrder: 0,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
}

/** An ioredis stand-in that has finished its handshake and never delivers. */
function inertRedis(): Redis {
  return Object.assign(new EventEmitter(), {
    status: 'ready',
    subscribe: async (...channels: string[]) => channels.length,
    unsubscribe: async () => 0,
    publish: async () => 0,
    disconnect: () => {},
    quit: async () => 'OK',
  }) as unknown as Redis;
}

interface LanguagesCradle {
  readonly translationLanguages: { isEnabled(code: string): boolean };
}

let active: LanguageRecord[] = [];
let composed: ComposedI18n | undefined;

beforeEach(async () => {
  registryCache.__setEnabledForTesting(['_i18n']);
  active = [languageRow('de-DE', 'Deutsch')];
  composed = await composeI18n({
    em: () => {
      throw new Error('the language set never reads the database');
    },
    redis: inertRedis(),
    redisSubscriber: inertRedis(),
    activeLanguages: () => active,
  });
});

afterEach(async () => {
  await composed?.close();
  composed = undefined;
  registryCache.__setEnabledForTesting([]);
});

const buyerAsking = (acceptLanguage: string): FastifyRequest =>
  ({ headers: { 'accept-language': acceptLanguage }, actor: { kind: 'anonymous' } }) as unknown as FastifyRequest;

const ladder = () =>
  composeErrorEnvelopeOptions({
    errorTranslationTargets: {},
    adminUserReadPort: () => ({ findById: async () => null }) as never,
    translate: () => ({
      translate: async (moduleId: string, key: string) => `${moduleId}.${key}`,
      translatePlural: async () => {
        throw new Error('translatePlural is not used here');
      },
      translateRich: async () => {
        throw new Error('translateRich is not used here');
      },
    }),
  });

describe('_i18n composition — the translation-language set', () => {
  it('reads the active languages at boot', () => {
    const languages = composed!.cradle<LanguagesCradle>().translationLanguages;
    expect(languages.isEnabled('de')).toBe(true);
    expect(languages.isEnabled('en')).toBe(true);
    expect(languages.isEnabled('pl')).toBe(true);
    expect(languages.isEnabled('cs')).toBe(false);
  });

  it('refreshes on languages.changed', async () => {
    const languages = composed!.cradle<LanguagesCradle>().translationLanguages;
    active = [languageRow('cs-CZ', 'čeština')];
    composed!.eventBus.emit(LANGUAGE_CHANGED_EVENT, {} as never);
    await vi.waitFor(() => expect(languages.isEnabled('cs')).toBe(true));
    expect(languages.isEnabled('de')).toBe(false);
  });

  it("answers a buyer's Accept-Language in an enabled language through the error envelope's ladder", async () => {
    const resolve = ladder().resolvePreferredLanguage!;
    expect(await resolve(buyerAsking('de-AT,de;q=0.9'))).toBe('de');
  });

  it('stops answering in a language once it is deactivated', async () => {
    const languages = composed!.cradle<LanguagesCradle>().translationLanguages;
    active = [];
    composed!.eventBus.emit(LANGUAGE_CHANGED_EVENT, {} as never);
    await vi.waitFor(() => expect(languages.isEnabled('de')).toBe(false));
    const resolve = ladder().resolvePreferredLanguage!;
    expect(await resolve(buyerAsking('de-AT'))).toBe('en');
  });
});
