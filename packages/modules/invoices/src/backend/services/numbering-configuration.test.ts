import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { SettingsAdminPort } from '@endora-commerce/contracts';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';
import { NumberingConfigurationService } from './numbering-configuration.js';

/**
 * Issue #3200 — the server and the worker both pin the default channel's numbering pattern at boot.
 * The later write is refused; that is worth a warning only when nobody has stored the value.
 */
function boot(storedByTheOther: boolean) {
  let stored = false;
  const em = {
    fork: () => em,
    async findOne(entity: unknown) {
      if (entity === SalesChannel) return { id: 'channel', code: 'default' };
      if (entity === Setting) return { id: 'setting', globalValue: null };
      if (entity === SettingValue) return stored ? { id: 'value' } : null;
      return null;
    },
    async find() {
      return [];
    },
  };
  const settings = {
    async setValueForSubset() {
      stored = storedByTheOther;
      throw new Error('refused');
    },
  };
  const warnings: string[] = [];
  const service = new NumberingConfigurationService(
    () => em as unknown as EntityManager,
    () => settings as unknown as SettingsAdminPort,
    { info: () => undefined, warn: (_payload, message) => void warnings.push(message) },
  );
  return { service, warnings };
}

describe('invoices — the default channel pinned by two processes', () => {
  it('says nothing when the other process has stored the pattern', async () => {
    const { service, warnings } = boot(true);
    await service.reconcile();
    expect(warnings.filter((m) => m.includes('could not pin'))).toEqual([]);
  });

  it('warns when the write was refused and no value is stored', async () => {
    const { service, warnings } = boot(false);
    await service.reconcile();
    expect(warnings.filter((m) => m.includes('could not pin')).length).toBeGreaterThan(0);
  });
});
