/**
 * Issue #2248 — the environment the backend test harness resolves its module
 * list with.
 *
 * The ORM configuration discovers installed packages from the process's own
 * `ENDORA_INSTANCE_ROOT`; the composition has to discover them from the same
 * root, or the harness composes an installed package's columns without its
 * manifest. The deployment stays the caller's choice (`options.deployment`),
 * never the process's, as it always has.
 *
 * Pure: no services, so it runs in the fast unit job.
 */
import { describe, expect, it } from 'vitest';
import { INSTANCE_ROOT_ENV } from '@endora-commerce/platform/packages';

import { harnessCompositionEnv } from '../../helpers/harness-composition-env.js';

describe('harnessCompositionEnv', () => {
  it('is empty for a bare-core run with no instance root', () => {
    expect(harnessCompositionEnv(undefined, {})).toStrictEqual({});
  });

  it('carries the deployment the caller selected', () => {
    expect(harnessCompositionEnv('example', {})).toStrictEqual({ DEPLOYMENT: 'example' });
  });

  it('never takes the deployment from the process', () => {
    expect(harnessCompositionEnv(undefined, { DEPLOYMENT: 'example' })).toStrictEqual({});
  });

  it('carries the instance root the process names, so the composition reads the ORM’s packages', () => {
    expect(harnessCompositionEnv(undefined, { [INSTANCE_ROOT_ENV]: '/srv/instance' })).toStrictEqual({
      [INSTANCE_ROOT_ENV]: '/srv/instance',
    });
    expect(harnessCompositionEnv('example', { [INSTANCE_ROOT_ENV]: '/srv/instance' })).toStrictEqual({
      DEPLOYMENT: 'example',
      [INSTANCE_ROOT_ENV]: '/srv/instance',
    });
  });

  it('leaves an empty or blank instance root out, as discovery does', () => {
    expect(harnessCompositionEnv(undefined, { [INSTANCE_ROOT_ENV]: '' })).toStrictEqual({});
    expect(harnessCompositionEnv(undefined, { [INSTANCE_ROOT_ENV]: '   ' })).toStrictEqual({});
  });
});
