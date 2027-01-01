import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Issue #2483 — the install participant refreshes `translation_bundles` and
 * nothing more: renames and override statuses are completed by the next boot
 * or `i18n:reload` (spec 206 FR-041, amended). When the refresh changed a
 * bundle, the participant says so through the orchestrator's logger, which on
 * the `module:install` path is the command's error channel — the operator who
 * just upgraded learns that `i18n:reload` finishes the job now.
 */

const installBundlesForModule = vi.fn();

vi.mock('./services/i18n-service.js', () => ({
  I18nService: class {
    installBundlesForModule = installBundlesForModule;
  },
}));

const { lifecycleParticipant } = await import('../manifest.js');

function run(changed: string[]) {
  installBundlesForModule.mockResolvedValue({ installed: ['en', 'pl'], changed });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const done = lifecycleParticipant.onModuleInstalled({
    moduleId: 'orders',
    manifest: { id: 'orders', i18n: { bundlesDir: 'i18n' } } as never,
    modulePath: '/srv/orders',
    em: {} as EntityManager,
    log,
  });
  return { done, log };
}

describe('the _i18n install participant (issue #2483)', () => {
  beforeEach(() => {
    installBundlesForModule.mockReset();
  });

  it('prints an i18n:reload hint when a bundle changed', async () => {
    const { done, log } = run(['en']);
    await done;

    expect(log.info).toHaveBeenCalledTimes(1);
    const line = String(log.info.mock.calls[0]?.[0]);
    expect(line).toContain('"orders"');
    expect(line).toContain('en');
    expect(line).toContain('i18n:reload');
  });

  it('prints nothing when no bundle changed', async () => {
    const { done, log } = run([]);
    await done;

    expect(installBundlesForModule).toHaveBeenCalledTimes(1);
    expect(log.info).not.toHaveBeenCalled();
  });
});
