import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type { TranslationCatalogue } from './translation-catalogue.js';
import { TranslationOverrideCommands, type TranslationOverrideCommandsDeps } from './translation-override-commands.js';

/**
 * Review of #2448 — what runs after a write has committed (the cross-process
 * announcement, the re-derivation of the channel rows beneath an instance
 * write) cannot undo it. A failure there is logged, and the write still
 * answers success: answering 500 for a saved write would make the operator
 * retry a change that is already in place.
 */

const ROW = {
  id: '00000000-0000-4000-8000-000000000001',
  surface: 'platform',
  namespace: 'orders',
  key: 'detail.title',
  language: 'pl',
  sales_channel_id: null,
  shape: 'message',
  forms: { other: 'Zamówienie' },
  base_hash: 'a'.repeat(64),
  base_forms_at_save: { other: 'Order' },
  status: 'current',
  revision: 3,
};

function fakeEm(): EntityManager {
  const execute = async (sql: string): Promise<unknown[]> => {
    if (sql.startsWith('select')) return [ROW];
    if (sql.includes('"translation_override_revision"')) return [{ value: 7 }];
    return [];
  };
  return { execute } as unknown as EntityManager;
}

function commands(overrides: Partial<TranslationOverrideCommandsDeps>, warnings: unknown[]): TranslationOverrideCommands {
  const em = fakeEm();
  return new TranslationOverrideCommands({
    commandBus: {
      run: (async (command: { run: (ctx: { em: EntityManager }) => Promise<{ result: unknown }> }) =>
        (await command.run({ em })).result) as never,
    },
    em: () => em,
    catalogueFor: () =>
      ({
        keyOf: async () => ({ namespace: 'orders', key: 'detail.title', shape: 'message' }),
      }) as unknown as TranslationCatalogue,
    isLanguageEnabled: () => true,
    isChannelActive: async () => true,
    publishChange: async () => undefined,
    deriveStatuses: async () => ({ changed: {}, touched: [], failed: 0 }),
    onAfterCommitFailed: (error) => warnings.push(error),
    ...overrides,
  });
}

const identity = { surface: 'platform' as const, namespace: 'orders', key: 'detail.title', language: 'pl', salesChannelId: null };

describe('TranslationOverrideCommands — after the commit', () => {
  it('answers success and logs when the re-derivation fails', async () => {
    const warnings: unknown[] = [];
    const subject = commands(
      {
        deriveStatuses: async () => {
          throw new Error('deriver down');
        },
      },
      warnings,
    );
    await expect(subject.remove({ ...identity, revision: 3 })).resolves.toBeUndefined();
    expect(warnings).toHaveLength(1);
  });

  it('answers success and logs when the announcement fails', async () => {
    const warnings: unknown[] = [];
    const subject = commands(
      {
        publishChange: async () => {
          throw new Error('redis down');
        },
      },
      warnings,
    );
    await expect(subject.remove({ ...identity, revision: 3 })).resolves.toBeUndefined();
    expect(warnings.length).toBeGreaterThanOrEqual(1);
  });
});
