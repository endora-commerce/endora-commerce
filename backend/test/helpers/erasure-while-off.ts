import { runWithoutTenantContext } from '../../src/tenancy/tenant-context.js';
import type { BackendServerHandle } from './test-server.js';

/**
 * What the platform's daily job does (issue #3915): run the erasure passes of the
 * modules that are off. With every module on it does nothing.
 */
export function runErasuresWhileOff(h: Pick<BackendServerHandle, 'container'>): Promise<void> {
  return runWithoutTenantContext(() => h.container.resolve<{ runWhileOff(): Promise<void> }>('erasurePassRegistry').runWhileOff());
}
