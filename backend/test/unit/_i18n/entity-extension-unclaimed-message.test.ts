import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { EntityManager } from '@mikro-orm/core';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { createEntityExtensionReads, registerErrorEnvelope } from '@endora-commerce/platform/composition';
import { DECLARED_ERROR_TRANSLATION_TARGETS } from '../../helpers/error-code-targets.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #1992 — `ENTITY_EXTENSION_UNCLAIMED` is served in the caller's language.
 *
 * The refusal names every unclaimed include in `details`, an array, and the
 * envelope fills a sentence's placeholders only from an object's scalar
 * members. A sentence with a placeholder in it therefore always fell back to
 * the thrower's English. The refusal is raised here by the platform's own
 * reads service, sent through the real envelope with the routing the platform
 * composes and a translator that behaves as both roots' do (`_i18n`'s
 * substitution, the written message for a missing key).
 */

const layout = await requireModuleLayout('[entity-extension-unclaimed-message]');
const CODE = ERROR_CODES.ENTITY_EXTENSION_UNCLAIMED;
const target = DECLARED_ERROR_TRANSLATION_TARGETS[CODE]!;

function bundle(moduleId: string, language: 'en' | 'pl'): Record<string, string> {
  const directory = layout.moduleDirectoryOf(moduleId);
  if (directory === null) throw new Error(`[entity-extension-unclaimed-message] no such module: ${moduleId}`);
  return JSON.parse(readFileSync(join(directory, 'i18n', `${language}.json`), 'utf8')) as Record<string, string>;
}

/** `_i18n`'s own substitution, and both roots' missing-key fallback. */
async function translate(args: {
  moduleId: string;
  key: string;
  language: string;
  originalMessage: string;
  params?: Record<string, string | number>;
}): Promise<string> {
  const sentence = bundle(args.moduleId, args.language === 'pl' ? 'pl' : 'en')[args.key];
  if (sentence === undefined) return args.originalMessage;
  return sentence.replace(/\{(\w+)\}/g, (_match, name: string) =>
    args.params?.[name] != null ? String(args.params[name]) : `{${name}}`,
  );
}

const reads = createEntityExtensionReads({
  registry: { loaderFor: () => undefined },
  state: { isPresent: () => true },
});

async function render(include: readonly `extensions.${string}`[], language: 'en' | 'pl') {
  const app = Fastify();
  registerErrorEnvelope(app, {
    errorTranslationTargets: DECLARED_ERROR_TRANSLATION_TARGETS,
    translateErrorMessage: translate,
    resolvePreferredLanguage: async () => language,
  });
  app.get('/raise', async () => {
    await reads.attach('customer_accounts.CustomerAccount', [{ id: 'a' }], { include }, {} as EntityManager);
    return { ok: true };
  });
  await app.ready();
  const response = await app.inject({ method: 'GET', url: '/raise' });
  await app.close();
  return {
    status: response.statusCode,
    language: response.headers['content-language'],
    body: response.json() as { error: { code: string; message: string; details?: unknown } },
  };
}

describe('ENTITY_EXTENSION_UNCLAIMED in the caller’s language (issue #1992)', () => {
  it('is routed to a sentence in both bundles, with no placeholder the envelope cannot fill', () => {
    for (const language of ['en', 'pl'] as const) {
      const sentence = bundle(target.moduleId, language)[target.key];
      expect(sentence, `${target.key} missing from ${target.moduleId}/${language}.json`).toBeTypeOf('string');
      expect(sentence).not.toMatch(/\{\w+\}/);
    }
  });

  it('answers a Polish caller with the Polish sentence, keeping every unclaimed include in details', async () => {
    const { status, language, body } = await render(['extensions.acme_probe', 'extensions.nobody_here'], 'pl');
    expect(status).toBe(422);
    expect(language).toBe('pl');
    expect(body.error.code).toBe(CODE);
    expect(body.error.message).toBe(
      'Co najmniej jedno z żądanych rozszerzeń nie jest udostępniane przez żaden zainstalowany moduł dla tego typu rekordu.',
    );
    expect(body.error.details).toEqual([
      { path: 'extensions.acme_probe', issue: 'unclaimed' },
      { path: 'extensions.nobody_here', issue: 'unclaimed' },
    ]);
  });

  it('answers an English caller with the English sentence', async () => {
    const { body } = await render(['extensions.acme_probe'], 'en');
    expect(body.error.message).toBe(
      'One or more requested extensions are not provided by any installed module for this record type.',
    );
    expect(body.error.details).toEqual([{ path: 'extensions.acme_probe', issue: 'unclaimed' }]);
  });
});
