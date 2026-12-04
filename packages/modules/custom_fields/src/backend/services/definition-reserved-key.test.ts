import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { supportedEntityTypeSchema, type SupportedEntityType } from '@endora-commerce/contracts';
import { applyCreateDefinition, applyRenameDefinitionKey, CustomFieldDefinitionError } from './custom-field-definition-apply.js';
import {
  CustomFieldDefinitionService,
  RESERVED_DEFINITION_KEY,
  RESERVED_KEY_ENTITY_TYPES,
} from './custom-field-definition.service.js';
import {
  RESERVED_DEFINITION_KEY as ADMIN_RESERVED_DEFINITION_KEY,
  RESERVED_KEY_ENTITY_TYPES as ADMIN_RESERVED_KEY_ENTITY_TYPES,
} from '../../admin/lib/definition-draft.js';
import type { CustomFieldDefinitionsCache } from './custom-field-definitions-cache.js';
import type { CustomFieldDefinitionApplyCreateInput } from '../../ports/index.js';

/**
 * `specs/193-admin-form-extensions/` D-300.56 as re-ruled (research R-29.4,
 * T126, T137 (a)) — a **new** customer or order definition may not be keyed
 * `extensions`. The customer page's custom-field body is the flat bag keyed by
 * definition key, and its declared form sends its slot values as `extensions`
 * beside them, so the key would be ambiguous there; the order custom-field body
 * is the other flat bag, reserved ahead of the declared form orders will adopt
 * (issue #2201). The refusal is the create path's and those two entities' alone:
 *
 * - no other entity takes a flat custom-field body (organizations nest theirs
 *   under `customFieldValues`);
 * - the shared key grammar, which list responses, the admin-kit filters and
 *   catalog's attribute keys reuse, is not touched, and neither is the `apply*`
 *   seam host-managed types are written through, nor the connector's rename;
 * - a stored definition keyed `extensions` stays as it is (the route keeps
 *   reading the key as that field).
 */

const RESERVED = 'extensions';

function input(entityType: SupportedEntityType, key = RESERVED): CustomFieldDefinitionApplyCreateInput {
  return {
    entityType,
    key,
    label: {},
    labelDefault: 'Extensions',
    valueType: 'text',
    required: false,
    audience: 'internal',
    sortOrder: 0,
    config: {},
    options: [],
  };
}

/** An EntityManager that finds nothing and records what is created. */
function emptyEm(): { em: EntityManager; created: unknown[] } {
  const created: unknown[] = [];
  const em = {
    findOne: async () => null,
    find: async () => [],
    create: (_entity: unknown, data: unknown) => {
      created.push(data);
      return data;
    },
    persist: () => em,
    flush: async () => undefined,
  } as unknown as EntityManager;
  return { em, created };
}

function service(em: EntityManager): { svc: CustomFieldDefinitionService; commands: unknown[] } {
  const commands: unknown[] = [];
  const bus = {
    run: async (command: unknown) => {
      commands.push(command);
      return {};
    },
  } as unknown as CommandBus;
  const cache = { publishInvalidate: async () => undefined } as unknown as CustomFieldDefinitionsCache;
  return { svc: new CustomFieldDefinitionService(() => em, cache, bus), commands };
}

async function outcome(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => null,
    (caught: unknown) => caught,
  );
}

const RESERVING: readonly SupportedEntityType[] = ['customer', 'order'];

describe('a new customer or order definition keyed extensions (D-300.56, T137 (a))', () => {
  it('is the one word, on the server and in the admin form’s pre-send check', () => {
    expect(RESERVED_DEFINITION_KEY).toBe(RESERVED);
    expect(ADMIN_RESERVED_DEFINITION_KEY).toBe(RESERVED);
  });

  it('is reserved on the same entities, on the server and in the admin form’s pre-send check', () => {
    expect([...RESERVED_KEY_ENTITY_TYPES].sort()).toEqual([...RESERVING]);
    expect([...ADMIN_RESERVED_KEY_ENTITY_TYPES].sort()).toEqual([...RESERVING]);
  });

  it('is said in English and Polish, by the server’s refusal and by the form’s pre-send check', () => {
    for (const language of ['en', 'pl']) {
      const bundle = JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
      expect(bundle['errors.CUSTOM_FIELD_KEY_RESERVED'], language).toBeTruthy();
      expect(bundle['customFields.validation.keyReserved'], language).toBeTruthy();
    }
  });

  it.each(RESERVING)('is refused at the create on %s, before anything is read or written, naming the key', async (entityType) => {
    const { em } = emptyEm();
    const { svc, commands } = service(em);
    const error = await outcome(svc.create({ ...input(entityType), options: [] } as never));
    expect(error).toBeInstanceOf(CustomFieldDefinitionError);
    expect((error as CustomFieldDefinitionError).code).toBe('key_reserved');
    expect((error as CustomFieldDefinitionError).details).toMatchObject({ key: RESERVED, entityType });
    expect(commands).toEqual([]);
  });

  it.each(supportedEntityTypeSchema.options.filter((entityType) => !RESERVING.includes(entityType)))(
    'is not this rule’s on %s: the create is not refused as reserved',
    async (entityType) => {
      const { em } = emptyEm();
      const { svc } = service(em);
      const error = await outcome(svc.create({ ...input(entityType), options: [] } as never));
      expect((error as CustomFieldDefinitionError | null)?.code).not.toBe('key_reserved');
    },
  );

  it.each(RESERVING)('admits a %s key that only contains the word', async (entityType) => {
    const { em } = emptyEm();
    const { svc, commands } = service(em);
    await svc.create({ ...input(entityType, 'extensions_note'), options: [] } as never);
    expect(commands).toHaveLength(1);
  });

  it.each(RESERVING)('leaves the apply seam and the connector rename alone on %s: neither is the admin create', async (entityType) => {
    const { em } = emptyEm();
    await expect(applyCreateDefinition(em, input(entityType))).resolves.toBeDefined();
    const id = '00000000-0000-4000-8000-000000193e51';
    const row = { id, entityType, key: 'erp_code' };
    const renaming = {
      findOne: async (_entity: unknown, where: Record<string, unknown>) => ('id' in where ? row : null),
      flush: async () => undefined,
    } as unknown as EntityManager;
    await applyRenameDefinitionKey(renaming, id, 'erp_code', RESERVED);
    expect(row.key).toBe(RESERVED);
  });
});
