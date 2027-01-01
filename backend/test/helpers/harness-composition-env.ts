import { INSTANCE_ROOT_ENV } from '@endora-commerce/platform/packages';

/**
 * The environment the backend test harness resolves its module list with
 * (issue #2248).
 *
 * Two keys and nothing else, each from where production's composition takes
 * it:
 *
 * - `DEPLOYMENT` comes from the caller (`BackendServerOptions.deployment`), never
 *   the process, so a test selects a deployment for its own server only — bare
 *   core for every test but the overlay ones (D-104).
 * - `ENDORA_INSTANCE_ROOT` comes from the process, because that is where the ORM
 *   configuration reads it: a file that installs a package into an instance
 *   root points the process at it before the ORM opens
 *   (`helpers/acme-erp-instance.ts`). The composition has to discover the same
 *   packages, or the harness merges an installed package's columns while never
 *   composing its manifest — its module, permissions and dependencies.
 *
 * An empty or blank root is left out, as `nodeModulesRootsFor` ignores it. Without
 * a root, discovery walks up from the running platform and refuses this
 * repository's own `packages/*` linked out of `node_modules`, so a run with no
 * instance root composes no installed package, as before.
 */
export function harnessCompositionEnv(
  deployment: string | undefined,
  processEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  if (deployment !== undefined) env['DEPLOYMENT'] = deployment;
  const instanceRoot = processEnv[INSTANCE_ROOT_ENV];
  if (typeof instanceRoot === 'string' && instanceRoot.trim().length > 0) env[INSTANCE_ROOT_ENV] = instanceRoot;
  return env;
}
