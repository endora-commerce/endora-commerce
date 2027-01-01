import { afterEach, describe, expect, it } from 'vitest';
import type { AdminSearchProviderQuery } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { createTaskAdminSearchProvider } from './admin-search-provider.js';
import { TaskStatusGraph, type TaskStatusDef } from './domain/task-status-graph.js';
import { TaskService, type TaskServiceDeps } from './services/task-service.js';
import type { TaskWorkflowRead } from './services/task-workflow-read.js';

/**
 * Issue #2557 — admin global search names a Task's status in the reader's
 * language, for every language enabled on the Languages screen, not only the
 * two the platform ships bundles in. The name is operator text, so it follows
 * `pickOperatorText`: the reader's language (exact, then its primary subtag),
 * the status's default name, English. A language that is not enabled reads
 * English.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

function status(overrides: Partial<TaskStatusDef>): TaskStatusDef {
  return {
    code: 'in_progress',
    name: {},
    defaultName: '',
    category: 'open',
    isInitial: true,
    weight: 100,
    color: '#64748b',
    ...overrides,
  };
}

/** The provider as `index.ts` composes it: `TaskService.statusLabel` over a workflow holding one status. */
function providerWith(def: TaskStatusDef) {
  const workflow = { graph: async () => new TaskStatusGraph([def], []) } as unknown as TaskWorkflowRead;
  const service = new TaskService({ workflow } as unknown as TaskServiceDeps);
  return createTaskAdminSearchProvider({
    search: async () => ({
      rows: [{ id: 't1', number: 'TSK-000001', title: 'Order the glass', status: def.code }],
      hasMore: false,
    }),
    statusLabel: (code, language) => service.statusLabel(code, language),
  });
}

function query(language: string): AdminSearchProviderQuery {
  return {
    text: 'TSK-1',
    likeEscaped: 'TSK-1',
    isUuid: false,
    fields: ['number', 'title'],
    limit: 5,
    language,
    adminUserId: 'admin-1',
    signal: { aborted: false },
  };
}

async function labelFor(def: TaskStatusDef, language: string): Promise<string | undefined> {
  const { hits } = await providerWith(def).search(query(language));
  return hits[0]?.status?.label;
}

describe('tasks admin search — status names in every enabled language', () => {
  it('gives the German operator name when de is enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const def = status({ name: { en: 'In progress', pl: 'W toku', de: 'In Bearbeitung' }, defaultName: 'In progress' });
    expect(await labelFor(def, 'de')).toBe('In Bearbeitung');
  });

  it('reads a name stored under a regional tag for its primary language', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const def = status({ name: { en: 'In progress', 'de-DE': 'In Bearbeitung' }, defaultName: 'In progress' });
    expect(await labelFor(def, 'de')).toBe('In Bearbeitung');
  });

  it('lets a de-DE reader fall back to the de name', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const def = status({ name: { en: 'In progress', de: 'In Bearbeitung' }, defaultName: 'In progress' });
    expect(await labelFor(def, 'de-DE')).toBe('In Bearbeitung');
  });

  it("reads the status's default name before English when there is no German name", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const def = status({ name: { en: 'In progress', pl: 'W toku' }, defaultName: 'W realizacji' });
    expect(await labelFor(def, 'de')).toBe('W realizacji');
  });

  it('reads English when there is neither a German nor a default name', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const def = status({ name: { en: 'In progress', pl: 'W toku' }, defaultName: '' });
    expect(await labelFor(def, 'de')).toBe('In progress');
  });

  it('reads English for a language that is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const def = status({ name: { en: 'In progress', de: 'In Bearbeitung' }, defaultName: 'W realizacji' });
    expect(await labelFor(def, 'de')).toBe('In progress');
  });
});
