import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerErrorEnvelope } from './error-envelope.js';
import type { ResponseMessageRef } from './response-messages.js';

/** Issue #2143 — a module's sentence for a line of a successful answer. */
const BUNDLE: Record<string, string> = {
  'carts.droppedLine.out_of_stock': 'Brak w magazynie',
  'carts.droppedLine.below_minimum': 'Poniżej minimum ({minimum})',
  'carts.errors.CART_FULL': 'Koszyk jest pełny.',
  'carts.errors.WITH_VALUE': 'Najwyżej {maximum}.',
};

function build(translate?: (key: string, params?: Record<string, string | number>) => string): FastifyInstance {
  const app = Fastify();
  registerErrorEnvelope(app, {
    errorTranslationTargets: {
      CART_FULL: { moduleId: 'carts', key: 'errors.CART_FULL' },
      WITH_VALUE: { moduleId: 'carts', key: 'errors.WITH_VALUE' },
    },
    resolvePreferredLanguage: async () => 'pl',
    ...(translate
      ? {
          translateErrorMessage: async ({ moduleId, key, language, params, originalMessage }) => {
            expect(language).toBe('pl');
            return translate(`${moduleId}.${key}`, params) || originalMessage;
          },
        }
      : {}),
  });
  app.post<{ Body: ResponseMessageRef }>('/line', async (request) => ({ message: await request.responseMessage(request.body) }));
  return app;
}

const fromBundle = (key: string, params: Record<string, string | number> = {}): string =>
  (BUNDLE[key] ?? '').replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));

async function messageOf(app: FastifyInstance, ref: ResponseMessageRef): Promise<string | null> {
  const response = await app.inject({ method: 'POST', url: '/line', payload: ref });
  expect(response.statusCode).toBe(200);
  await app.close();
  return (response.json() as { message: string | null }).message;
}

describe('request.responseMessage()', () => {
  it.each<[string, ResponseMessageRef, string]>([
    ['a key', { moduleId: 'carts', key: 'droppedLine.out_of_stock' }, 'Brak w magazynie'],
    ['a key with a value', { moduleId: 'carts', key: 'droppedLine.below_minimum', params: { minimum: 10 } }, 'Poniżej minimum (10)'],
    ['a refusal code, from its owner’s bundle', { code: 'CART_FULL' }, 'Koszyk jest pełny.'],
  ])('answers the sentence of %s', async (_case, ref, sentence) => {
    expect(await messageOf(build(fromBundle), ref)).toBe(sentence);
  });

  it.each<[string, ResponseMessageRef]>([
    ['a key no bundle has', { moduleId: 'carts', key: 'droppedLine.gone' }],
    ['a code no module owns', { code: 'NOBODYS' }],
    ['a value nobody gave', { moduleId: 'carts', key: 'droppedLine.below_minimum' }],
    ['a refusal whose sentence needs a value', { code: 'WITH_VALUE' }],
  ])('answers nothing, never a key, for %s', async (_case, ref) => {
    expect(await messageOf(build(fromBundle), ref)).toBeNull();
  });

  it('answers nothing when no translator is composed, or it fails', async () => {
    const ref = { moduleId: 'carts', key: 'droppedLine.out_of_stock' };
    expect(await messageOf(build(), ref)).toBeNull();
    expect(
      await messageOf(
        build(() => {
          throw new Error('switched off');
        }),
        ref,
      ),
    ).toBeNull();
  });
});
