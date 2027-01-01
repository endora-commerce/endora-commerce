import { describe, expect, it } from 'vitest';

import { alreadyInstalledLine } from './install.js';
import type { InstallResult } from '../services/orchestrator.js';

/**
 * Issue #2566 — `install` on an already-installed module now reconciles its
 * settings, so the line `module:install` prints for it says when that wrote
 * something. An upgrade that registers a release's new settings and reports
 * "no-op" for every module would hide the one thing the operator ran it for.
 */
function result(settings: Partial<InstallResult['settings']> = {}): InstallResult {
  return {
    moduleId: 'organizations',
    version: '1.1.0',
    state: 'already-installed',
    appliedMigrations: [],
    settings: { addedGroups: 0, addedSettings: 0, updatedGroups: 0, updatedSettings: 0, ...settings },
    hookDurationMs: 0,
    totalDurationMs: 3,
  };
}

describe('the already-installed line', () => {
  it('stays a no-op when nothing was reconciled', () => {
    expect(alreadyInstalledLine('organizations', result())).toBe(
      '[install] organizations 1.1.0 — already installed (no-op)\n',
    );
  });

  it('names the settings a release added', () => {
    expect(alreadyInstalledLine('organizations', result({ addedGroups: 1, addedSettings: 5 }))).toBe(
      '[install] organizations 1.1.0 — already installed; settings reconciled: +1 groups, +5 settings (~0 updated)\n',
    );
  });

  it('names updated settings as well', () => {
    expect(alreadyInstalledLine('organizations', result({ updatedSettings: 2 }))).toContain(
      'settings reconciled: +0 groups, +0 settings (~2 updated)',
    );
  });
});
