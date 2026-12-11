import { randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus, CommandContext } from '@endora-commerce/platform/commands';
import { makeCreateConfigurationCommand } from '../commands/create-configuration.command.js';
import { makeUpdateConfigurationCommand } from '../commands/update-configuration.command.js';
import type { CredentialConfiguration } from '../entities/credential-configuration.entity.js';
import { llmConfigurationType } from '../types/llm.type.js';
import { ConfigurationTypeRegistry } from './configuration-type-registry.js';
import { CredentialsService } from './credentials.service.js';
import { decryptSecretValue, encryptSecretValue } from './secret-value-codec.js';

/**
 * A secret credential field is bound to the configuration and field it is
 * stored in: the create and update commands seal it for the row they write,
 * and `resolve` opens it only there. A value saved again through the product's
 * own flows is sealed afresh for its new place; a stored value copied into
 * another row does not open.
 */
const KEY = randomBytes(32).toString('base64');

function registry(): ConfigurationTypeRegistry {
  const r = new ConfigurationTypeRegistry();
  r.register(llmConfigurationType);
  return r;
}

function storedRow(id: string, code: string, values: Record<string, unknown>): CredentialConfiguration {
  return {
    id,
    code,
    name: code,
    typeCode: 'llm',
    providerCode: 'anthropic',
    values,
    version: 1,
  } as unknown as CredentialConfiguration;
}

function contextWith(row: CredentialConfiguration | null): CommandContext {
  const em = {
    findOne: async () => row,
    create: (_cls: unknown, data: Record<string, unknown>) => ({ ...data }),
    persist: () => ({ flush: async () => undefined }),
    flush: async () => undefined,
  } as unknown as EntityManager;
  return { em } as unknown as CommandContext;
}

function serviceOver(rows: CredentialConfiguration[]): CredentialsService {
  return new CredentialsService({
    emFactory: () =>
      ({
        findOne: async (_cls: unknown, where: { code: string }) =>
          rows.find((r) => r.code === where.code) ?? null,
      }) as unknown as EntityManager,
    commandBus: {} as CommandBus,
    registry: registry(),
    secretEncryptionKey: KEY,
  });
}

describe('credentials — a secret field is bound to where it is stored [unit]', () => {
  it('create seals each secret for the row it persists', async () => {
    const command = makeCreateConfigurationCommand({
      data: {
        code: 'llm-main',
        name: 'Main LLM',
        typeCode: 'llm',
        providerCode: 'anthropic',
        values: { apiKey: 'sk-live', model: 'claude-opus-4-8' },
      },
      registry: registry(),
      secretEncryptionKey: KEY,
    });
    const { result } = await command.run(contextWith(null));
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      decryptSecretValue(result.values['apiKey'], { configurationId: result.id, field: 'apiKey' }, KEY),
    ).toBe('sk-live');
    expect(await serviceOver([result]).resolve('llm-main')).toMatchObject({
      status: 'ok',
      values: { apiKey: 'sk-live' },
    });
  });

  it('update seals a re-entered secret for the row it belongs to', async () => {
    const row = storedRow('row-1', 'llm-main', { apiKey: 'legacy', model: 'm' });
    const command = makeUpdateConfigurationCommand({
      code: 'llm-main',
      data: { values: { apiKey: 'sk-rotated' } },
      registry: registry(),
      secretEncryptionKey: KEY,
    });
    await command.run(contextWith(row));
    expect(
      decryptSecretValue(row.values['apiKey'], { configurationId: 'row-1', field: 'apiKey' }, KEY),
    ).toBe('sk-rotated');
  });

  it('resolve refuses a stored value copied from another configuration', async () => {
    const source = storedRow('row-1', 'llm-main', {
      apiKey: encryptSecretValue('sk-live', { configurationId: 'row-1', field: 'apiKey' }, KEY),
      model: 'm',
    });
    const copy = storedRow('row-2', 'llm-copy', { apiKey: source.values['apiKey'], model: 'm' });
    const service = serviceOver([source, copy]);
    expect(await service.resolve('llm-main')).toMatchObject({ values: { apiKey: 'sk-live' } });
    await expect(service.resolve('llm-copy')).rejects.toThrow();
  });
});
