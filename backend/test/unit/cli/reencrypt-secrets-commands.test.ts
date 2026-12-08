import { describe, expect, it } from 'vitest';
import { collectModuleCommands } from '@endora-commerce/platform/cli';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';

/**
 * Every module that stores values encrypted under `SETTINGS_SECRET_ENCRYPTION_KEY`
 * or `MFA_SECRET_ENCRYPTION_KEY` declares a `reencrypt-secrets` command, so an
 * operator who rotates a key can move every stored value onto the current key
 * before removing the previous one. The command is reached as
 * `cli <module id> reencrypt-secrets`, which an instance built with the
 * `endora` CLI runs through the same dispatcher.
 */
const MODULES_STORING_ENCRYPTED_VALUES = ['credentials', 'mfa', 'product_feeds', 'settings'];

describe('reencrypt-secrets commands', () => {
  const commands = collectModuleCommands(REGISTERED_MANIFESTS);

  it.each(MODULES_STORING_ENCRYPTED_VALUES)('%s declares reencrypt-secrets', (moduleId) => {
    const command = commands.find((c) => c.moduleId === moduleId && c.name === 'reencrypt-secrets');
    expect(command).toBeDefined();
    expect(command!.command.help).toContain('--dry-run');
  });
});
